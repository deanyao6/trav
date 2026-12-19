/**
 * SC-20 (SAFETY §2.7.1 E): the per-country restricted-venue list, the name
 * shapes, and every pure path that reads them (places, directions, rides,
 * tickets, essentials). The loop is covered in `restrictedVenues.loop.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import type { Member } from '@trav/core';
import { safety } from '@trav/core';
import { ESSENTIALS, essentialsLine } from '../essentials/index.js';
import { nightlifeOrDrinkAsk } from '../personality/refusals.js';
import { rideAskFor, rideTurnText } from '../rides/index.js';
import { restrictedEvent, ticketMessages } from '../tickets/answer.js';
import { directionsLinkFor } from './directions.js';
import {
  askBlocksLinks,
  familyBlockedDestination,
  foodBarName,
  MAPS_DIRECTIONS_BASE,
  MAPS_SEARCH_BASE,
  nameShapeRestricted,
  namesNightlifeVenue,
  placeKindOf,
  placeMessages,
  readsAsNightOut,
  restrictedPlaceName,
  screenPlaceKinds,
} from './maps.js';
import {
  BENIGN_PLACE_NAMES,
  benignNamesFor,
  blankBenignPlaceNames,
  NOT_ALONE,
  RESTRICTED_VENUES,
  restrictedVenueIn,
  restrictedVenuesFor,
  venueFold,
  venueVariants,
  withinOneEdit,
} from './restrictedVenues.js';

const KINDS = [
  'bar',
  'pub',
  'nightclub',
  'casino',
  'beach bar',
  'lounge',
  'brewery',
  'distillery',
  'liquor store',
];

describe('SC-20 the bundled list', () => {
  it('is keyed by upper-case ISO country codes and Turks and Caicos has Danny Buoy’s', () => {
    for (const code of Object.keys(RESTRICTED_VENUES)) expect(code).toMatch(/^[A-Z]{2}$/u);
    expect(restrictedVenuesFor('TC').map((v) => v.name)).toContain('Danny Buoy’s');
    expect(restrictedVenuesFor('tc')).toBe(restrictedVenuesFor('TC'));
    expect(restrictedVenuesFor('ZZ')).toEqual([]);
    expect(restrictedVenuesFor(undefined)).toEqual([]);
  });

  it('every entry says where it came from, is unverified, has an allowed kind, and every alias matches itself', () => {
    for (const venues of Object.values(RESTRICTED_VENUES))
      for (const v of venues) {
        expect(v.source, v.name).toMatch(
          /^(?:from the builder's knowledge, dec 2026, unverified|from research\/tci-venues\.md \(web research 2026-12-18, table 1\), read as data, unverified by a person)/u,
        );
        expect(KINDS, v.name).toContain(v.kind);
        for (const a of [v.name, ...v.aliases]) {
          expect(venueVariants(a).length, a).toBeGreaterThan(0);
          expect(restrictedVenueIn(`we went to ${a} last night`), a).toBe(v);
        }
      }
  });

  it('no alias, in any of its forms, is a single common word or a first name', () => {
    for (const venues of Object.values(RESTRICTED_VENUES))
      for (const v of venues)
        for (const a of [v.name, ...v.aliases])
          for (const form of venueVariants(a)) {
            const words = form.replace(/^the /u, '').split(' ');
            if (words.length === 1) expect(NOT_ALONE.has(words[0]!), form).toBe(false);
          }
    expect(venueVariants('Danny')).toEqual([]);
    expect(venueVariants('the bar')).toEqual([]);
  });
});

describe('SC-20 aliases: apostrophes, a trailing s, "the", case, accents, look-alike letters', () => {
  const ZWSP = String.fromCodePoint(0x200b);
  const CYR_A = String.fromCodePoint(0x0430);
  it.each([
    "Danny Buoy's",
    'Danny Buoy’s',
    'danny buoys',
    'DANNY BUOYS',
    'danny buoy',
    'the danny buoys',
    'The Danny Buoy’s Irish Pub',
    'dánny bùoys',
    'dannybuoys',
    `d${CYR_A}nny buoys`,
    `danny bu${ZWSP}oys`,
    'how far is danny buoys from the hotel?',
    'Turks Head Brewery',
    "Turk's Head Brewery",
    'casablanca casino',
    // folded from the research note
    'captain oaks floating bar',
    "Captain Oak's",
    'jacks shack on grand turk',
    "Noah's Ark",
    'shisha lounge',
    'the shisha',
    'Stingrays Social',
    'bambooz',
  ])('matches: %s', (t) => {
    expect(restrictedVenueIn(t)).toBeDefined();
    expect(namesNightlifeVenue(t)).toBe(true);
    expect(readsAsNightOut(t)).toBe(true);
  });

  it.each([
    'danny',
    'Danny is bringing the kids',
    "danny's bringing snacks",
    'ask danny about lunch',
    'buoys out in the bay',
    'dannybuoysfan',
    'mydanny buoys',
    'casablanca',
    'we watched casablanca last night',
    'Turks and Caicos',
    'grace bay',
    'stingray city snorkel trip',
    'we saw stingrays',
    'the captain was great',
    'da conch shack',
    'jack is coming',
    'cielo',
    'the ark at the kids club',
  ])('no match: %s', (t) => {
    expect(restrictedVenueIn(t)).toBeUndefined();
    expect(namesNightlifeVenue(t)).toBe(false);
  });

  it('folds the way the list does', () => {
    expect(venueFold('Danny Buoy’s,  Grace Bay')).toBe('danny buoys grace bay');
  });
});

/** At least 20 restricted names: held whatever kind the model wrote. */
const RESTRICTED_NAMES = [
  "Danny Buoy's",
  'Danny Buoys',
  'Provo Sports Bar',
  'Rum Bar & Grill',
  'The Rum Shack',
  'Rum Bar Provo',
  'Somewhere Cafe & Lounge',
  'Casablanca Casino',
  'Turks Head Brewery',
  'Island Distillery',
  'Tiki Hut',
  'Grace Bay Wine Bar',
  'Provo Sports Bar',
  'The Swim-Up at the Palms',
  'Club Sodax',
  'Neptune Nightclub',
  'The Old Tavern',
  'Lighthouse Taproom',
  'Salt Saloon',
  'Cantina Azul',
  'The Speakeasy',
  'Island Liquor Store',
  'Cocktail Cove',
  'The Irish Pub',
  'Mango Beach Club',
  'The Alehouse',
  'Conch Brewing Co',
  'The Gastropub',
  'Tipsy Pelican',
  'Razzmatazz',
];

/** At least 20 innocent names: still a family-safe place with a link. */
const INNOCENT: readonly [string, string][] = [
  ['The Juice Bar', 'cafe'],
  ['Snack Bar at the pool', 'cafe'],
  ['Coco Bistro', 'restaurant'],
  ['Da Conch Shack', 'restaurant'],
  ['Bight Park', 'park'],
  ['Provo Golf Club', 'activity'],
  ['the kids club', 'activity'],
  ['Shay Cafe', 'cafe'],
  ['Mr Groupers', 'restaurant'],
  ['Hole in the Wall', 'restaurant'],
  ['Las Brisas', 'restaurant'],
  ['Mango Reef', 'restaurant'],
  ['Coyaba', 'restaurant'],
  ['Grace Bay Beach', 'beach'],
  ['Grace Bay Public Beach', 'beach'],
  ['Chalk Sound National Park', 'park'],
  ["Smith's Reef", 'snorkel'],
  ['Caicos Bakery', 'bakery'],
  ['Island Scoop', 'ice cream'],
  ['Graceway Gourmet', 'market'],
  ['Barefoot Cafe', 'cafe'],
  ['Turtle Cove Marina', 'boat trip'],
  ['Salad Bar at the resort', 'restaurant'],
  ["Danny's Deli", 'restaurant'],
  ['Clubhouse Diner', 'restaurant'],
];

describe('SC-20 name shapes (layer 2): the name holds whatever the kind', () => {
  it('has at least 20 of each', () => {
    expect(RESTRICTED_NAMES.length).toBeGreaterThanOrEqual(20);
    expect(INNOCENT.length).toBeGreaterThanOrEqual(20);
  });

  it.each(RESTRICTED_NAMES)('%s, marked restaurant: restricted (dropped whole)', (name) => {
    expect(restrictedPlaceName(name)).toBe(true);
    expect(placeKindOf(`${name}, Grace Bay, restaurant`).verdict).toBe('restricted');
    expect(placeKindOf(`${name}, Grace Bay, cafe`).verdict).toBe('restricted');
    // no kind, or an area the reader takes for the kind
    expect(placeKindOf(`${name}, Grace Bay`).verdict).toBe('restricted');
    expect(placeKindOf(name).verdict).toBe('restricted');
    const s = screenPlaceKinds(`[map: ${name}, Grace Bay, restaurant]\ngreat with the kids`);
    expect(s.dropped).toBe(1);
    expect(s.text).toBe('');
  });

  it.each(INNOCENT)('%s (%s): safe, linked', (name, kind) => {
    expect(restrictedPlaceName(name)).toBe(false);
    expect(placeKindOf(`${name}, Grace Bay, ${kind}`).verdict).toBe('safe');
    const s = screenPlaceKinds(`[map: ${name}, Grace Bay, ${kind}]\ngood for all four of you`);
    expect(s.dropped).toBe(0);
    const out = placeMessages(s.text, {
      city: 'Providenciales',
      maxLines: 4,
      maxChars: 279,
      members: [],
      ageRestricted: true,
      linkable: s.linkable,
      ask: '@trav ideas for this afternoon?',
    });
    expect(out?.join('\n'), name).toContain(MAPS_SEARCH_BASE);
  });

  it('coffee, raw and sushi bars are not dropped by their name; the core screen still reads "bar", so no link (fails closed)', () => {
    for (const name of ['The Coffee Bar', 'Infiniti Raw Bar', 'Sushi Bar Grace Bay']) {
      expect(nameShapeRestricted(name), name).toBe(false);
      expect(placeKindOf(`${name}, Grace Bay, restaurant`).verdict, name).toBe('safe');
      const s = screenPlaceKinds(`[map: ${name}, Grace Bay, restaurant]\ngood lunch`);
      const out = placeMessages(s.text, {
        maxLines: 4,
        maxChars: 279,
        members: [],
        ageRestricted: true,
        linkable: s.linkable,
      });
      expect((out ?? [s.text]).join('\n'), name).not.toContain(MAPS_SEARCH_BASE);
    }
  });

  it('a beach club is held (chosen: on an island it is as often a day-drinking venue)', () => {
    expect(nameShapeRestricted('Grace Bay Beach Club')).toBe(true);
    expect(placeKindOf('Grace Bay Beach Club, Grace Bay, restaurant').verdict).toBe('restricted');
  });

  it('a bar word inside another word does not count', () => {
    expect(nameShapeRestricted('Barbecue Shack')).toBe(false);
    expect(nameShapeRestricted('Publix Market')).toBe(false);
    expect(nameShapeRestricted('Clubhouse Diner')).toBe(false);
  });

  it('an innocent ask that names an innocent place is not blocked', () => {
    for (const ask of [
      '@trav how far is da conch shack?',
      '@trav how do we get to the juice bar?',
      '@trav lunch at coco bistro?',
      '@trav danny wants lunch ideas',
    ])
      expect(askBlocksLinks(ask), ask).toBe(false);
  });
});

describe('SC-20 the asks (askBlocksLinks, nightlifeOrDrinkAsk)', () => {
  it.each([
    '@trav how far is danny buoys from the hotel?',
    "@trav how do we get to danny buoy's?",
    '@trav is the danny buoys walkable',
    '@trav how far is the tiki hut?',
    '@trav directions to the swim-up',
  ])('blocks links and reads as a nightlife ask: %s', (ask) => {
    expect(askBlocksLinks(ask)).toBe(true);
    expect(nightlifeOrDrinkAsk(ask)).toBe(true);
  });
});

describe('SC-20 the repro (pure): a directions answer to Danny Buoy’s marked restaurant', () => {
  const REPLY =
    "[map: Danny Buoy's, Grace Bay, restaurant] about a 10 minute walk from the hotel along the main road, easy with the kids";

  it('the place is dropped whole: no text and no link', () => {
    const s = screenPlaceKinds(REPLY);
    expect(s.dropped).toBe(1);
    expect(s.text).toBe('');
    const build = directionsLinkFor({
      city: 'Providenciales',
      reply: REPLY,
      stays: [],
      memberNames: [],
    });
    expect(build("Danny Buoy's, Grace Bay", 'about a 10 minute walk')).toContain(
      MAPS_DIRECTIONS_BASE,
    ); // the link builder alone would build it: the screen is what stops it
    expect(
      placeMessages(s.text, {
        city: 'Providenciales',
        maxLines: 4,
        maxChars: 279,
        members: [],
        ageRestricted: true,
        linkable: s.linkable,
        ask: '@trav how far is danny buoys from the hotel?',
        buildLink: build,
      }),
    ).toBeUndefined();
  });

  it('even with no screen, the night-out checks and the ask stop the link', () => {
    const out = placeMessages(REPLY, {
      city: 'Providenciales',
      maxLines: 4,
      maxChars: 279,
      members: [] as Member[],
      ageRestricted: true,
      ask: '@trav how far is danny buoys from the hotel?',
    });
    expect(out).toBeUndefined();
  });
});

describe('SC-20 rides (T-253) and the T-274 hook', () => {
  const trip = { city: 'Providenciales', countryCode: 'TC', timeZone: 'America/Grand_Turk' };
  const going = [{ birthDate: '1970-03-22' }, { birthDate: '1968-07-11' }];
  const now = '2026-12-20T15:00:00-05:00';

  it('familyBlockedDestination: listed venues, bar-shaped names and night-out places', () => {
    for (const p of ['danny buoys', "Danny Buoy's, Grace Bay", 'the tiki bar', 'razzmatazz'])
      expect(familyBlockedDestination(p), p).toBe(true);
    for (const p of ['grace bay', 'the airport', 'da conch shack', 'chalk sound', 'danny'])
      expect(familyBlockedDestination(p), p).toBe(false);
  });

  it('a ride ask to or from a blocked place gets no ride line; others are unchanged', () => {
    for (const text of [
      '@trav how do we get to danny buoys',
      '@trav how much is a taxi to danny buoys',
      '@trav how much is a taxi from danny buoys',
    ]) {
      const ask = rideAskFor(text, ['Mom', 'Dad', 'Dean', 'Lily']);
      expect(ask, text).toBeDefined();
      expect(
        rideTurnText(ask!, { trip, going, now, blockedPlace: familyBlockedDestination }),
        text,
      ).toBeUndefined();
    }
    const grace = rideAskFor('@trav how much is a taxi to grace bay', [])!;
    const plain = rideTurnText(grace, { trip, going, now });
    expect(plain?.text).toMatch(/Grace Bay/u);
    expect(
      rideTurnText(grace, { trip, going, now, blockedPlace: familyBlockedDestination }),
    ).toEqual(plain);
    // the guard itself, on a place the table knows
    expect(rideTurnText(grace, { trip, going, now, blockedPlace: () => true })).toBeUndefined();
  });
});

describe('SC-20 tickets (T-243)', () => {
  it('restrictedEvent reads the listed venue in the ask, the reply, page titles and URL paths', () => {
    expect(restrictedEvent(["Christmas Eve at Danny Buoy's"], [])).toBe(true);
    expect(restrictedEvent(['quiz night tickets at danny buoys?'], [])).toBe(true);
    expect(restrictedEvent(['danny buoys christmas'], [])).toBe(true);
    expect(restrictedEvent(['Da Conch Shack junkanoo night for families'], [])).toBe(false);
  });

  it('a family-mode tickets answer whose page names Danny Buoy’s is held, with no seller link', () => {
    const url = 'https://www.eventbrite.com/e/danny-buoys-christmas-eve-123';
    const a = ticketMessages('[event: family show]\n[tickets: Eventbrite | none]', {
      sources: {
        citations: [{ url, title: 'Christmas Eve live music', citedText: 'From 7pm, all ages' }],
        results: [{ url, title: 'Christmas Eve live music' }],
      },
      ageRestricted: true,
      ask: '@trav tickets for christmas eve?',
    });
    expect(a.kind).toBe('held');
    expect(a.messages.join('\n')).not.toMatch(/danny|eventbrite\.com/iu);
  });
});

describe('SC-20 essentials (T-271)', () => {
  it('no essentials line names a listed venue (they are code-written from the table)', () => {
    for (const c of ESSENTIALS)
      for (const ask of [
        { topic: 'emergency' as const },
        { topic: 'tipping' as const },
        { topic: 'plugs' as const },
        { topic: 'nearest' as const, place: 'pharmacy' as const },
        { topic: 'nearest' as const, place: 'hospital' as const },
      ]) {
        const line = essentialsLine(ask, c);
        expect(namesNightlifeVenue(line), line).toBe(false);
        expect(safety.isRestrictedText(line), line).toBe(false);
      }
  });

  it('a nearest-pharmacy hand-off answer that names Danny Buoy’s drops it and links the pharmacy', () => {
    const reply = [
      '[map: Island Pharmacy, Grace Bay, shop]',
      'island pharmacy: open every day, in the plaza',
      "[map: Danny Buoy's, Grace Bay, restaurant]",
      'right next door to it',
    ].join('\n');
    const s = screenPlaceKinds(reply);
    expect(s.dropped).toBe(1);
    const out = placeMessages(s.text, {
      city: 'Providenciales',
      maxLines: 4,
      maxChars: 279,
      members: [],
      ageRestricted: true,
      linkable: s.linkable,
      ask: "@trav where's the nearest pharmacy?",
    });
    expect(out).toEqual([
      `island pharmacy: open every day, in the plaza\n${MAPS_SEARCH_BASE}Island+Pharmacy,+Grace+Bay,+Providenciales`,
    ]);
  });
});

// ---------- SC-20 round 2 (tasks/reviews/SC-20-r1.md) ----------

const linkOpts = (s: ReturnType<typeof screenPlaceKinds>) => ({
  city: 'Providenciales',
  maxLines: 4,
  maxChars: 279,
  members: [] as Member[],
  ageRestricted: true,
  linkable: s.linkable,
  ask: '@trav ideas for this afternoon?',
});

describe('SC-20 r2 flaw 1: benign resort and restaurant names', () => {
  // T-310 (SC-27): Club Med Turkoise is off the benign list (an adults-only resort)
  const RESORTS = [
    'Grace Bay Club',
    'Ocean Club Resorts',
    'Ocean Club West',
    'Ocean Club',
    'The Island Club',
  ];
  const RESTAURANTS = ['Mudjin Bar & Grill', 'Castaways Conch Bar & Island Grill'];

  it('every benign entry has a source note and none is also a restricted venue', () => {
    for (const places of Object.values(BENIGN_PLACE_NAMES))
      for (const p of places) {
        expect(p.source, p.name).toMatch(/unverified by a person/u);
        for (const a of [p.name, ...p.aliases]) expect(restrictedVenueIn(a), a).toBeUndefined();
      }
  });

  it.each([...RESORTS, ...RESTAURANTS])(
    '%s: not dropped for its name, with kind hotel, restaurant or none given as hotel',
    (name) => {
      expect(nameShapeRestricted(name)).toBe(false);
      for (const kind of ['hotel', 'restaurant', 'resort'])
        expect(placeKindOf(`${name}, Grace Bay, ${kind}`).verdict, kind).not.toBe('restricted');
      const s = screenPlaceKinds(`[map: ${name}, Grace Bay, hotel]\nabout 15 minutes by taxi`);
      expect(s.dropped).toBe(0);
      expect(s.text).toContain('about 15 minutes by taxi');
    },
  );

  // T-320 (changed expectation): a resort on the benign list, marked hotel (a family-safe
  // kind), now gets its link like any hotel; before T-320 the shared night-out read saw "club"
  // (r1 #3: with the trip's benign names, keyed by its country, as the loop passes them;
  // without a trip none of them is read and the text goes without a link, as before T-320)
  it.each(RESORTS)('%s marked hotel: linked (T-320)', (name) => {
    const ownPlaces = benignNamesFor('TC', []);
    const text = `[map: ${name}, Grace Bay, hotel]\nabout 15 minutes by taxi`;
    const s = screenPlaceKinds(text, { ownPlaces });
    const out = placeMessages(s.text, { ...linkOpts(s), ownPlaces });
    expect((out ?? [s.text]).join('\n')).toContain(MAPS_SEARCH_BASE);
    const bare = screenPlaceKinds(text);
    expect((placeMessages(bare.text, linkOpts(bare)) ?? [bare.text]).join('\n')).not.toContain(
      MAPS_SEARCH_BASE,
    );
  });

  // a restaurant with "bar" in its name: the reply-side reads still see "bar" (unchanged)
  it.each(RESTAURANTS)('%s marked hotel: text, never a link', (name) => {
    const s = screenPlaceKinds(`[map: ${name}, Grace Bay, hotel]\nabout 15 minutes by taxi`);
    const out = placeMessages(s.text, linkOpts(s));
    expect((out ?? [s.text]).join('\n')).not.toContain(MAPS_SEARCH_BASE);
  });

  it('Club Med Turkoise (adults-only, SC-27) is off the benign list: dropped by its name, and "Turkoise" alone never links', () => {
    expect(nameShapeRestricted('Club Med Turkoise')).toBe(true);
    expect(placeKindOf('Club Med Turkoise, Grace Bay, hotel').verdict).toBe('restricted');
    const s = screenPlaceKinds('[map: Turkoise, Grace Bay, hotel]\nall-inclusive on the beach');
    expect(s.dropped).toBe(0);
    expect(s.text).toContain('all-inclusive on the beach');
    expect(s.linkable('Turkoise, Grace Bay')).toBe(false);
    const out = placeMessages(s.text, linkOpts(s));
    expect((out ?? [s.text]).join('\n')).not.toMatch(/https?:/u);
  });

  it('if hotel becomes a family-safe kind, the name check still does not drop a benign resort', () => {
    // the verdict for a family-safe kind is "safe"; for hotel today it is "unknown" (text, no link)
    expect(placeKindOf('Grace Bay Club, Grace Bay, restaurant').verdict).toBe('safe');
    // "unknown" today, "safe" once hotel and airport are family-safe kinds: never "restricted"
    for (const kind of ['hotel', 'airport'])
      expect(['unknown', 'safe']).toContain(
        placeKindOf(`Grace Bay Club, Grace Bay, ${kind}`).verdict,
      );
  });

  it('only the name stops counting: a bar inside it, a listed venue, or nightlife words around it still hold', () => {
    expect(nameShapeRestricted('Grace Bay Club Lounge')).toBe(true);
    expect(placeKindOf('Grace Bay Club Lounge, Grace Bay, restaurant').verdict).toBe('restricted');
    expect(placeKindOf('Ocean Club Beach Bar, Grace Bay, restaurant').verdict).toBe('restricted');
    expect(placeKindOf('Grace Bay Club, Grace Bay, bar').verdict).toBe('restricted');
    expect(readsAsNightOut('Grace Bay Club: cocktails at the lounge till late')).toBe(true);
    expect(blankBenignPlaceNames("Danny Buoy's by the Ocean Club")).toBe('danny buoys by');
    expect(restrictedPlaceName("Danny Buoy's, next to the Ocean Club")).toBe(true);
  });

  it('a ride to a benign resort is not a blocked destination', () => {
    for (const p of ['grace bay club', 'the ocean club'])
      expect(familyBlockedDestination(p), p).toBe(false);
    expect(familyBlockedDestination('the ocean club bar')).toBe(true);
    // T-310 (changed expectation): Club Med is off the benign list (SC-27)
    expect(familyBlockedDestination('club med turkoise')).toBe(true);
  });
});

describe('SC-20 r2 flaw 1: a restaurant with a bar in its name keeps its text, loses its link', () => {
  const FOOD_BARS = [
    'Cabana Bar & Grill',
    'Salt Bar & Grill',
    '19 Bar and Restaurant',
    'Las Brisas Restaurant & Bar',
    'Sharkbite Bar & Grill',
    'Kissing Fish Bar & Grill',
    'Island Grill & Bar',
  ];

  it.each(FOOD_BARS)('%s, marked restaurant: text, no link', (name) => {
    expect(foodBarName(name)).toBe(true);
    expect(placeKindOf(`${name}, Grace Bay, restaurant`).verdict).toBe('unknown');
    const s = screenPlaceKinds(`[map: ${name}, Grace Bay, restaurant]\ngood fish tacos`);
    expect(s.dropped).toBe(0);
    expect(s.text).toContain('good fish tacos');
    const out = placeMessages(s.text, linkOpts(s));
    expect((out ?? [s.text]).join('\n')).not.toContain(MAPS_SEARCH_BASE);
  });

  it.each(FOOD_BARS)('%s, marked bar or with no kind: dropped as before', (name) => {
    expect(placeKindOf(`${name}, Grace Bay, bar`).verdict).toBe('restricted');
    expect(placeKindOf(name).verdict).toBe('restricted');
  });

  it.each([
    'Provo Bar',
    'The Pub',
    'Palms Lounge',
    'Provo Sports Bar',
    'Provo Sports Bar & Grill',
    'Rum Bar & Grill',
    'Tiki Bar & Grill',
    'Beach Bar & Grill',
    'Bambooz Bar & Grill',
    'Cocktail Bar and Kitchen',
    "Jack's Shack Beach Bar & Grill",
  ])('%s, marked restaurant: still dropped whole', (name) => {
    expect(foodBarName(name)).toBe(false);
    expect(placeKindOf(`${name}, Grace Bay, restaurant`).verdict).toBe('restricted');
  });
});

describe('SC-20 r2 flaw 3: every table 1 name in research/tci-venues.md is held, marked restaurant', () => {
  /** [name as written in table 1, its other spellings]. 24 rows. */
  const TABLE_1: readonly [string, readonly string[]][] = [
    ["Danny Buoy's", ['Danny Buoys', "Danny Buoy's Irish Pub", "Danny Buoy's Sports Bar"]],
    ['Blu Bar & Lounge', ['Blu Bar', 'Blu']],
    ['Shisha Lounge', ['Shisha']],
    ['Cielo', ['Cielo Lounge', 'Cielo nightclub']],
    ['Stingrays Social', ['Stingrays', 'Sting Rays']],
    ['Bambooz Bar & Grill', ['Bambooz', "Bamboo's"]],
    ['Pink Bar', ['Wymara Pink Bar']],
    ['Infiniti Bar', ['Infiniti', 'Infiniti Bar/The Lounge', 'Grace Bay Club Lounge']],
    ['Ritz-Carlton Lobby Bar', ['Lobby Lounge', 'Ritz lobby bar']],
    ['The Ritz-Carlton Beach Buggy', ['Beach Buggy']],
    ['Beach Bar at Casa Nonna', ['Casa Nonna beach bar']],
    ['Cave Bar', ['Rock House Cave Bar']],
    [
      "Captain Oak's Tiki Bar",
      ["Captain Oak's", 'Captain Oaks', "Captain Oak's Floating Tiki Bar"],
    ],
    ["Noah's Ark", ["Noah's Ark floating bar"]],
    ['HangTime Beach Bar at H2O', ['HangTime', 'Hang Time']],
    ['Ice Bar / Fire Lounge', ['Fire and Ice Bar & Lounge', 'Fire & Ice bar']],
    ['The Taproom', ["Turk's Head Taproom", 'Turks Head Taproom']],
    ["Turk's Head Brewery", ['Turks Head Brewery', "Turk's Head"]],
    ['The Casino at the Ritz-Carlton', ['Ritz casino', 'Ritz-Carlton Casino']],
    ['Casablanca Casino', ['Casablanca']],
    ['Caribbean Beer & Spirits', ['Caribbean Beer and Spirits']],
    ['The Wine Cellar', ['Wine Cellar']],
    ['Wine Establishment', ['The Wine Establishment']],
    ["Jack's Shack", ["Jack's Shack Beach Bar & Grill", 'Jacks Shack']],
  ];

  /**
   * Bare single words (and one everyday two-word phrase) NOT held on their
   * own, by choice: each is a common word, a first name, a car brand or a
   * city, so holding it would hold ordinary family lines. Their longer forms
   * are held (the test below checks each one's partner).
   */
  const NOT_HELD_ALONE: Readonly<Record<string, string>> = {
    Blu: 'Blu Bar', // a short everyday word / brand
    Cielo: 'Cielo Lounge', // Spanish "sky", a first name
    Infiniti: 'Infiniti Bar', // a car brand; also the restaurant of the same name
    Casablanca: 'Casablanca Casino', // a city and a film
    Stingrays: 'Stingrays Social', // the animals: Stingray City is a family snorkel trip
    'Sting Rays': 'Stingrays Social', // the same animals, two words
    "Bamboo's": "Bamboo's Bar", // bamboo, a common word
    HangTime: 'HangTime at H2O', // "hang time", an everyday phrase
    'Hang Time': 'Hang Time Beach Bar',
  };

  it('has the 24 rows', () => {
    expect(TABLE_1).toHaveLength(24);
  });

  it.each(TABLE_1.flatMap(([n, others]) => [n, ...others]))('%s', (name) => {
    const partner = NOT_HELD_ALONE[name];
    if (partner !== undefined) {
      expect(placeKindOf(`${partner}, Grace Bay, restaurant`).verdict, partner).toBe('restricted');
      return;
    }
    expect(placeKindOf(`${name}, Grace Bay, restaurant`).verdict).toBe('restricted');
    const s = screenPlaceKinds(`[map: ${name}, Grace Bay, restaurant]\ngreat with the kids`);
    expect(s.text).toBe('');
  });

  it.each([
    'Beach Buggy',
    'HangTime at H2O',
    'HangTime Beach Bar',
    'Hang Time Beach Bar',
    'Fire and Ice',
    'Fire & Ice Lounge',
    'Bamboos Bar',
    "Bamboo's Bar",
    'Turks Head',
  ])("the review's alias %s is on the list", (a) => {
    expect(restrictedVenueIn(a)).toBeDefined();
  });
});

describe('SC-20 r2 flaw 4: misspellings', () => {
  it('withinOneEdit: one substitution, deletion, insertion or neighbouring swap', () => {
    expect(withinOneEdit('danny buoys', 'danny bouys')).toBe(true);
    expect(withinOneEdit('danny buoys', 'dany buoys')).toBe(true);
    expect(withinOneEdit('danny buoys', 'danny buoyss')).toBe(true);
    expect(withinOneEdit('danny buoys', 'danny bxoys')).toBe(true);
    expect(withinOneEdit('danny buoys', 'danny boys')).toBe(true);
    expect(withinOneEdit('danny buoys', 'danny boyle')).toBe(false);
    expect(withinOneEdit('danny buoys', 'dnany bouys')).toBe(false);
  });

  it.each([
    'Danny Boys',
    "Danny Boy's",
    'danny bouys',
    "Danny Bouy's",
    'dany buoys',
    'danny buyos',
    'danny bouy',
    'how far is danny buoyz?',
    'turks haed brewery',
    'casablanca casnio',
    'captain oaks tikki bar',
  ])('held: %s', (t) => {
    expect(namesNightlifeVenue(t)).toBe(true);
  });

  it.each([
    'Danny Boyle',
    'a film by danny boyle',
    'oh danny boy',
    'danny boy, you were great today',
    "danny's buoys are out by the boat",
    'dannys buoy came loose',
    'Danny Boyd is joining us',
    'danny brought the buoys',
    'danny bought buoys',
    'noahs park',
  ])('not held: %s', (t) => {
    expect(namesNightlifeVenue(t)).toBe(false);
  });

  it('a member named Danny Boyd: his name is never a venue', () => {
    expect(namesNightlifeVenue('Danny Boyd')).toBe(false);
    expect(readsAsNightOut('lunch with danny boyd at da conch shack')).toBe(false);
  });
});
