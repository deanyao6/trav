/**
 * T-320, T-324 and T-310 (SAFETY §2.7.1 E), the pure matchers:
 *  - T-320: a benign place name (the bundled list, the group's own stay) is
 *    blanked before every ask-level night-out read, and read-side by the
 *    reply checks and the outbound screen; a bar or drink word beside it
 *    still holds.
 *  - T-324: misspelt and short forms of a listed pub ("Dany Boys", "Danny's",
 *    "Danny B's", "D. Buoy's") are held in a marker's name or next to a cue,
 *    never from a member's name alone.
 *  - T-310: the one-edit match never lands on an ordinary word, the cactus,
 *    "HangTime", the food-bar rule, Club Med off the benign list, SC-26.
 * The loop journeys are in `familyHotel.loop.test.ts`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Activity, Group, IsoDateTime, Member, Trip } from '@trav/core';
import { safety } from '@trav/core';
import {
  adultsOnlyAsk,
  minorNightlifeRefusal,
  nightlifeOrDrinkAsk,
} from '../personality/refusals.js';
import { rideAskFor, rideTurnText } from '../rides/index.js';
import { BARCELONA_RIDES, type RidePlace } from '../rides/cityFares.js';
import { cityRideTurn } from '../rides/cityRides.js';
import {
  askBlocksLinks,
  askIsNightOut,
  familyBlockedDestination,
  foodBarName,
  MAPS_SEARCH_BASE,
  nameShapeRestricted,
  namesNightlifeVenue,
  ownBenignStays,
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
  editLandsOnOrdinaryWord,
  namesAdultsOnlyStay,
  replyBenignNames,
  restrictedVenueIn,
  shortVenueFormIn,
  withoutBenignPlaces,
} from './restrictedVenues.js';

interface GroupFixture {
  readonly group: Group;
  readonly members: Member[];
  readonly trip: Trip;
  readonly activities: Activity[];
}
const TCI = JSON.parse(
  readFileSync(
    join(
      import.meta.dirname,
      '..',
      '..',
      '..',
      '..',
      'fixtures',
      'groups',
      'turks-and-caicos.json',
    ),
    'utf8',
  ),
) as GroupFixture;
const NOW: IsoDateTime = '2026-06-22T19:00:00-04:00';
const member = (id: string): Member => TCI.members.find((m) => m.memberId === id)!;
/** The trip's benign names as the loop passes them (r1 #3: keyed by the trip's country). */
const TC = benignNamesFor(TCI.trip.countryCode, []);

function refusal(text: string, ownPlaces: readonly string[] = TC, who = 'mem_tci_dean') {
  return minorNightlifeRefusal({
    group: TCI.group,
    members: TCI.members,
    trip: TCI.trip,
    activities: TCI.activities,
    me: member(who),
    text,
    now: NOW,
    ownPlaces,
  });
}

function routed(text: string, ownPlaces: readonly string[] = TC) {
  return adultsOnlyAsk(
    {
      text,
      sender: member('mem_tci_dean'),
      lane: 'group',
      reason: 'at_mention',
      ownPlaces,
    },
    TCI.members,
    NOW,
  );
}

/** Every ask-level night-out read, as the loop and the settings flow call them. */
function anyAskRead(ask: string, own: readonly string[] = TC): string[] {
  const hits: string[] = [];
  if (askIsNightOut(ask, own)) hits.push('askIsNightOut');
  if (askBlocksLinks(ask, own)) hits.push('askBlocksLinks');
  if (nightlifeOrDrinkAsk(ask, own)) hits.push('nightlifeOrDrinkAsk');
  if (refusal(ask, own) !== undefined) hits.push('minorNightlifeRefusal');
  return hits;
}

describe('T-320 the family asks about its own hotel: no ask-level read sees a club', () => {
  it('the fixture is family mode with a 14-year-old', () => {
    expect(safety.isFamilyMode(TCI.group, TCI.members, NOW)).toBe(true);
  });

  it.each([
    '@trav how far is grace bay club from the airport?',
    '@trav how far is the grace bay club from the airport?',
    '@trav how far is the ocean club from the airport?',
    '@trav how much is a taxi from the airport to ocean club?',
    '@trav how much is a taxi from the airport to grace bay club?',
    '@trav how much is a taxi from grace bay club to da conch shack?',
    '@trav how do we get to ocean club',
    '@trav is Grace Bay Club walkable from the beach?',
    '@trav does ocean club west have a kids pool?',
    '@trav breakfast near the Ocean Club East?',
    '@trav how far is mudjin bar & grill from the ferry?',
    '@trav is castaways good for lunch?',
    '@trav how far is GRACE BAY CLUB from the airport?',
  ])('%s', (ask) => {
    expect(anyAskRead(ask)).toEqual([]);
    expect(routed(ask)).toBeUndefined();
  });

  it('the minor asking gets the same: not refused', () => {
    expect(refusal('@trav how far is grace bay club from the airport?', TC, 'mem_tci_lily')).toBe(
      undefined,
    );
  });

  it('the ride destination check: a resort is not a blocked destination', () => {
    for (const p of ['grace bay club', 'the ocean club', 'ocean club west', 'the island club']) {
      expect(familyBlockedDestination(p, TC), p).toBe(false);
      // with no trip at hand, SC-20's reading of a name (every country's list) is unchanged
      expect(familyBlockedDestination(p), p).toBe(false);
    }
  });

  it('r1 #3: without the trip country none of the bundled names is read (fails closed)', () => {
    const ask = '@trav how far is grace bay club from the airport?';
    expect(anyAskRead(ask, [])).toContain('askBlocksLinks');
    expect(anyAskRead(ask, benignNamesFor(undefined, []))).toContain('askBlocksLinks');
    expect(anyAskRead(ask, benignNamesFor('ES', []))).toContain('askBlocksLinks');
    expect(familyBlockedDestination('grace bay club', [])).toBe(true);
    // a group's own stay still counts with no country
    const own = benignNamesFor(undefined, ownBenignStays(['Grace Bay Club']));
    expect(anyAskRead(ask, own)).toEqual([]);
  });

  it('r1 #3: a family trip in Spain: "ocean club marbella pool party" is held', () => {
    const es = benignNamesFor('ES', []);
    const ask = '@trav ocean club marbella pool party?';
    expect(anyAskRead(ask, es)).toEqual(
      expect.arrayContaining(['askBlocksLinks', 'nightlifeOrDrinkAsk']),
    );
    expect(
      readsAsNightOut('ocean club marbella: the pool party starts at 4', { ownPlaces: es }),
    ).toBe(true);
    expect(
      safety.screenOutbound(
        { id: 'm', groupId: 'g', to: { kind: 'group' }, text: 'ocean club marbella pool party' },
        {
          group: TCI.group,
          members: TCI.members,
          trip: { ...TCI.trip, countryCode: 'ES' },
          consent: () => undefined,
          now: NOW,
          benignPlaceNames: replyBenignNames(es),
        },
      ).outbound,
    ).toBeNull();
  });

  it.each([
    '@trav how far is the grace bay club bar?',
    '@trav is the lounge at ocean club open?',
    '@trav what time does the club open tonight?',
    '@trav ocean club happy hour?',
    '@trav is club med nice for the kids?',
    '@trav how far is club med turkoise?',
    '@trav cocktails at grace bay club tonight?',
    '@trav grace bay club for drinks later?',
    '@trav is there a swim-up bar at ocean club?',
    '@trav wine at the island club?',
  ])('still held: %s', (ask) => {
    const hits = anyAskRead(ask);
    expect(hits).toContain('askBlocksLinks');
    expect(hits).toContain('nightlifeOrDrinkAsk');
  });

  it('still held by the refusal itself (a nightlife or drink tag beside the name)', () => {
    for (const ask of [
      '@trav how far is the grace bay club bar?',
      '@trav what time does the club open tonight?',
      '@trav ocean club happy hour?',
      '@trav is club med nice for the kids?',
      '@trav cocktails at grace bay club tonight?',
    ])
      expect(refusal(ask), ask).toBeDefined();
  });

  it('a bar beside a benign name is a blocked ride destination', () => {
    for (const p of ['the ocean club bar', 'grace bay club lounge', 'club med'])
      expect(familyBlockedDestination(p), p).toBe(true);
  });
});

describe('T-320 withoutBenignPlaces: the name goes, everything else stays as written', () => {
  it('keeps digits, punctuation and every other word', () => {
    expect(withoutBenignPlaces('@trav is Grace Bay Club open till 2am?', { own: TC })).toBe(
      '@trav is   open till 2am?',
    );
    expect(withoutBenignPlaces('18+ at the ocean club?', { own: TC })).toBe('18+ at the  ?');
    expect(withoutBenignPlaces('no name here', { own: TC })).toBe('no name here');
    // r1 #3: nothing is blanked without the trip's names
    expect(withoutBenignPlaces('@trav is Grace Bay Club open?')).toBe(
      '@trav is Grace Bay Club open?',
    );
  });

  it('a bar word next to the name stays', () => {
    expect(withoutBenignPlaces('the grace bay club bar', { own: TC }).trim()).toBe(
      'the   bar'.trim(),
    );
    expect(withoutBenignPlaces('the lounge at ocean club', { own: TC })).toMatch(
      /^the lounge at\s+$/u,
    );
  });

  it('reply scope: resorts only; restaurants with "bar" stay readable', () => {
    expect(withoutBenignPlaces('mudjin bar & grill', { scope: 'reply', own: TC })).toBe(
      'mudjin bar & grill',
    );
    expect(withoutBenignPlaces('mudjin bar & grill', { own: TC }).trim()).toBe('');
  });

  it('keep: a benign name inside a remembered dropped place is left alone', () => {
    expect(
      withoutBenignPlaces('is grace bay club open?', {
        own: TC,
        keep: ['Grace Bay Club Lounge, Grace Bay, bar'],
      }),
    ).toBe('is grace bay club open?');
  });

  it('reply-side reads: a resort in a reply is not a night out; beside a bar it is', () => {
    const o = { ownPlaces: TC };
    expect(readsAsNightOut('grace bay club: on the beach, quiet pool', o)).toBe(false);
    expect(readsAsNightOut('ocean club west is right on grace bay', o)).toBe(false);
    expect(readsAsNightOut('the grace bay club bar is lovely', o)).toBe(true);
    expect(readsAsNightOut('Grace Bay Club: cocktails at the lounge till late', o)).toBe(true);
    // without the trip's names a resort in prose reads as written (as before T-320)
    expect(readsAsNightOut('grace bay club: on the beach, quiet pool')).toBe(true);
  });
});

describe('T-320 r1 #2: a stay whose "club" is the restricted part is never benign', () => {
  it.each([
    'Strip Club Villa',
    'Gentlemens Club Resort',
    "Gentlemen's Club Resort",
    'Smokers Club Resort',
    'Kush Club Resort',
    'Club 18+ Resort',
    'Club 21 Resort',
    'Midnight Club Resort',
    'The Late Club Resort',
    'Players Club Resort',
    'Cigar Club Hotel',
    'Swingers Club Resort',
    'Night Club Hotel',
    'Party Club Resort',
    'Sunset Club Bar Resort',
    'Club Sunset',
  ])('rejected: %s', (name) => {
    expect(ownBenignStays([name])).toEqual([]);
  });

  it.each([
    ['Sunset Beach Club', 'sunset beach club'],
    ['Grace Bay Club', 'grace bay club'],
    ['The Island Club', 'island club'],
    ['Coral Yacht Club Villas', 'coral yacht club villas'],
    ['Kids Club Resort', 'kids club resort'],
    ['Club Paradise Resort', 'club paradise resort'],
  ])('accepted: %s', (name, form) => {
    expect(ownBenignStays([name])).toEqual([form]);
  });

  // r2 #1: a stay word is needed ("Ocean Club West" is bundled, not an own stay); an
  // adults-only stay never counts
  it.each([
    'Ocean Club West',
    'Palm Club & Spa',
    'The Wymara Club',
    'Club Hedonism Resort',
    'Hedonism II',
  ])('r2 #1 rejected: %s', (name) => {
    expect(ownBenignStays([name])).toEqual([]);
  });

  it('r2 #1: Hedonism is an adults-only stay', () => {
    expect(namesAdultsOnlyStay('Hedonism II')).toBe(true);
    expect(namesAdultsOnlyStay('a week at hedonism')).toBe(true);
  });

  // T-312 (review T-320 r3 #1): the name without its club words is restricted to the core
  // tagger or says an adult word
  it.each([
    'Club Sex Resort',
    'Sex Club Resort',
    'Vape Club Inn',
    'Spirits Club Resort',
    'Club Ecstasy Resort',
    'Club Molly Villa',
    'Club Cocaine Villa',
    '420 Club Resort',
    'Burlesque Club Hotel',
    'Club Nudist Resort',
    'Club Lust Resort',
    'Club XXX Resort',
    'Erotic Club Hotel',
    'Club Fetish Villa',
    'Cannabis Club Resort',
    'Weed Club Inn',
    'Hash Club Hotel',
    'Vapes Club Inn',
    'Cocktail Lounge Club Resort',
  ])('T-312 rejected: %s', (name) => {
    expect(ownBenignStays([name])).toEqual([]);
  });

  it.each([
    ['Sunset Beach Club', 'sunset beach club'],
    ['Coral Yacht Club Villas', 'coral yacht club villas'],
    ['Kids Club Resort', 'kids club resort'],
    ['Spirit Cove Resort', 'spirit cove resort'],
    ['Harbour Club Villas', 'harbour club villas'],
  ])('T-312 still accepted: %s', (name, form) => {
    expect(ownBenignStays([name])).toEqual([form]);
  });
});

describe('T-320 r1 #1: a benign name never matches across a sentence, clause or line break', () => {
  const CROSS = [
    'beach day at grace bay. club tonight for mom and dad',
    'morning on grace bay, club tonight 🎉',
    'spend the day on grace bay, club after dinner',
    'the island. club tonight is fun',
    'grace bay\nclub tonight',
    'grace bay 🎉 club tonight',
    'grace bay;club tonight',
    'grace bay.  club tonight',
    'grace bay / club tonight',
    'grace bay - - club tonight',
  ];

  it.each(CROSS)('reply read holds: %s', (t) => {
    expect(readsAsNightOut(t, { ownPlaces: TC })).toBe(true);
    expect(withoutBenignPlaces(t, { own: TC, scope: 'reply' })).toContain('club');
  });

  it.each([
    '@trav after grace bay, club tonight?',
    '@trav grace bay, club tonight?',
    '@trav grace bay. club tonight?',
  ])('ask held: %s', (ask) => {
    expect(anyAskRead(ask)).toEqual(
      expect.arrayContaining(['askBlocksLinks', 'nightlifeOrDrinkAsk', 'minorNightlifeRefusal']),
    );
  });

  it('"near grace bay, club med has a kids club": club med is still read', () => {
    expect(anyAskRead('@trav near grace bay, club med has a kids club')).toContain(
      'askBlocksLinks',
    );
  });

  it.each([
    'grace bay club',
    'Grace-Bay-Club',
    'grace  bay\tclub',
    'ocean club west',
    'GRACE BAY CLUB',
  ])('one name: blanked (%s)', (t) => {
    expect(withoutBenignPlaces(t, { own: TC }).trim()).toBe('');
  });

  it('an abbreviation dot inside a name: "st. regis" and "st.regis"', () => {
    const own = ['st regis grace bay'];
    expect(withoutBenignPlaces('the St. Regis Grace Bay pool', { own }).trim()).toBe(
      'the   pool'.trim(),
    );
    expect(withoutBenignPlaces('st.regis grace bay', { own }).trim()).toBe('');
    expect(withoutBenignPlaces('stay at st. regis. grace bay club tonight', { own })).toContain(
      'grace bay',
    );
  });

  it('SC-20 name blanking keeps the break', () => {
    expect(blankBenignPlaceNames('Grace Bay. Club Tonight')).toContain('club');
    expect(blankBenignPlaceNames('Grace Bay Club').trim()).toBe('');
    expect(nameShapeRestricted('Grace Bay, Club')).toBe(true);
    expect(nameShapeRestricted('Golf. Club')).toBe(true);
    expect(nameShapeRestricted('Provo Golf Club')).toBe(false);
    expect(foodBarName('Salt Bar & Grill')).toBe(true);
    expect(foodBarName('Salt Bar. Grill')).toBe(false);
  });

  it('the cactus excuse never reaches across a break; turks head is the brewery there', () => {
    expect(restrictedVenueIn("turk's head cactus")).toBeUndefined();
    expect(restrictedVenueIn("drinks at turk's head. cactus garden after")).toBeDefined();
  });
});

describe('T-320 the group’s own stay (trip lodging) is benign as a name', () => {
  it('which lodging names count', () => {
    expect(
      ownBenignStays([
        'Sunset Beach Club',
        'Palm Club Resort',
        'The Wymara Club',
        'Seven Stars Resort',
        // not: too short, a listed venue, adults-only, bar-like once "club" is out, no name left
        'The Club',
        'Beach Club',
        'Club Resort',
        "Danny Buoy's",
        'Danny Buoys Club',
        'Club Med Turkoise',
        'Rum Bar Hotel',
        'The Tiki Club',
        'Cocktail Club Resort',
        'Party Beach Club',
      ]),
    ).toEqual(['sunset beach club', 'palm club resort', 'seven stars resort']);
  });

  it('a lodging whose name is a listed restricted venue is never blanked', () => {
    const own = ownBenignStays(["Danny Buoy's"]);
    expect(own).toEqual([]);
    expect(anyAskRead('@trav how far is danny buoys from the airport?', own)).toContain(
      'askBlocksLinks',
    );
  });

  it('"X Beach Club" as the stay: its asks go; without the stay they are held', () => {
    const own = ownBenignStays(['Sunset Beach Club']);
    const ask = '@trav how far is sunset beach club from the airport?';
    expect(anyAskRead(ask, own)).toEqual([]);
    expect(routed(ask, own)).toBeUndefined();
    expect(familyBlockedDestination('sunset beach club', own)).toBe(false);
    expect(placeKindOf('Sunset Beach Club, Grace Bay, hotel', own).verdict).toBe('safe');
    // without it on the trip, a beach club is held (SC-20's choice)
    expect(anyAskRead(ask)).toContain('nightlifeOrDrinkAsk');
    expect(familyBlockedDestination('sunset beach club')).toBe(true);
    expect(placeKindOf('Sunset Beach Club, Grace Bay, hotel').verdict).toBe('restricted');
    // a night-out word beside the stay still holds
    expect(anyAskRead('@trav drinks at sunset beach club tonight?', own)).toContain(
      'minorNightlifeRefusal',
    );
  });
});

describe('T-310 / SC-27 Club Med is off the benign list', () => {
  it('not on BENIGN_PLACE_NAMES; on the adults-only stays; "club med" in an ask holds', () => {
    const names = Object.values(BENIGN_PLACE_NAMES)
      .flat()
      .flatMap((p) => [p.name, ...p.aliases]);
    expect(names.join('|')).not.toMatch(/club med/iu);
    expect(namesAdultsOnlyStay('Club Med Turkoise, Grace Bay')).toBe(true);
    expect(namesAdultsOnlyStay('turkoise')).toBe(true);
    expect(namesAdultsOnlyStay('grace bay club')).toBe(false);
    expect(anyAskRead('@trav how far is club med?')).toContain('minorNightlifeRefusal');
    expect(ownBenignStays(['Club Med Turkoise'])).toEqual([]);
  });
});

describe('T-324 misspelt and short forms of a listed pub', () => {
  it.each(['Dany Boys', 'dany boys', "Dany Boy's", 'how far is dany boys?', 'DANY BOYS tonight'])(
    'two edits, one in each word, same first letters: held (%s)',
    (t) => {
      expect(restrictedVenueIn(t)?.name).toBe('Danny Buoy’s');
      expect(namesNightlifeVenue(t)).toBe(true);
    },
  );

  it.each([
    'Danny Boyd',
    'Danny Boyle',
    "danny's buoys are out by the boat",
    'dannys buoy came loose',
    'denny buys the ice cream',
    'danny bays',
    'donny bays',
    'dan buys',
    'daddy buys lunch',
  ])('not two edits of a name, or an ordinary word: not held (%s)', (t) => {
    expect(restrictedVenueIn(t)).toBeUndefined();
  });

  it.each([
    "Danny's",
    'Dannys',
    "Danny B's",
    'Danny B',
    "D. Buoy's",
    'D Buoys',
    'Dannys pub',
    "Danny's Irish Pub",
  ])('as a marker name, whatever the kind: held (%s)', (name) => {
    expect(shortVenueFormIn(name, { nameField: true })).toBeDefined();
    expect(restrictedPlaceName(name)).toBe(true);
    for (const kind of ['restaurant', 'cafe', 'hotel'])
      expect(placeKindOf(`${name}, Grace Bay Road, ${kind}`).verdict, kind).toBe('restricted');
    const s = screenPlaceKinds(`[map: ${name}, Grace Bay Road, restaurant]\nan easy walk`);
    expect(s.dropped).toBe(1);
    expect(s.text).toBe('');
  });

  it('"[map: Dany Boys, …, restaurant]": dropped whole', () => {
    expect(placeKindOf('Dany Boys, Grace Bay Road, restaurant').verdict).toBe('restricted');
  });

  it.each(["Danny's Deli", 'Dannys Diner', "Danny's Pizza Place"])(
    'a name that only starts with the possessive: not held (%s)',
    (name) => {
      expect(shortVenueFormIn(name, { nameField: true })).toBeUndefined();
      expect(placeKindOf(`${name}, Grace Bay, restaurant`).verdict).toBe('safe');
    },
  );

  it.each([
    "danny's is the irish one on grace bay road",
    'dannys pub is a 5 minute walk',
    "d. buoy's tonight?",
    "danny b's has pints and burgers",
    "try danny's, the bar by the plaza",
  ])('in prose next to a cue (pub, bar, irish, pint, tonight): held (%s)', (t) => {
    expect(shortVenueFormIn(t)).toBeDefined();
  });

  it('r2 #3: a safe phrase, a mitzvah or a pint of milk is no cue', () => {
    const m = { memberNames: ['Jack', 'Noah', 'Danny'] };
    for (const t of [
      "jack's bar mitzvah photos",
      "noah's pint glass of milk",
      'jacks snack bar',
      "jack's bat mitzvah",
      "noah's pint of ice cream",
      "noah's pint-sized cousin",
    ]) {
      expect(shortVenueFormIn(t, m), t).toBeUndefined();
      expect(shortVenueFormIn(t), t).toBeUndefined();
    }
    expect(shortVenueFormIn('dannys pub', m)).toBeDefined();
    expect(shortVenueFormIn("danny b's for a pint", m)).toBeDefined();
  });

  it('r1 #4: with a member named Danny, "irish" is not a cue; a cue is within 3 words', () => {
    const m = { memberNames: ['Danny'] };
    expect(shortVenueFormIn("danny's irish cousin is visiting", m)).toBeUndefined();
    expect(shortVenueFormIn("danny's irish cousin is visiting")).toBeDefined();
    expect(shortVenueFormIn("danny's is the irish one")).toBeDefined();
    expect(shortVenueFormIn("danny's is the irish one", m)).toBeUndefined();
    expect(shortVenueFormIn("danny's has pints", m)).toBeDefined();
    // more than 3 words away: no cue
    expect(shortVenueFormIn("danny's flight lands early so we can grab a pint")).toBeUndefined();
    expect(shortVenueFormIn("we can grab a pint and then danny's")).toBeDefined();
  });

  it('"tonight" is not a cue when the short form is a member’s name', () => {
    expect(shortVenueFormIn("Danny's coming tonight")).toBeDefined();
    expect(shortVenueFormIn("Danny's coming tonight", { memberNames: ['Danny'] })).toBeUndefined();
    // a stronger cue still counts with a Danny in the group
    expect(shortVenueFormIn("danny's has great pints", { memberNames: ['Danny'] })).toBeDefined();
  });

  /** 20 innocent sentences: no form of the pub, in a group with a Danny and in one without. */
  const INNOCENT = [
    "Danny's coming too",
    "danny's bringing snacks",
    "Danny's flight lands at 3",
    'danny buys the ice cream',
    "Danny's Deli has great sandwiches",
    'we can drop danny at the dock',
    "danny's sunscreen is in the car",
    'D. Smith booked the snorkel tour',
    'the buoys mark the swim area',
    'danny boy is his favourite song',
    "Jack's Shark tours leave at 9",
    'Captain Oats is the boat for the kids',
    'Jacks Snack stand by the pool',
    'Bench Buggy rentals by the beach',
    "turk's head cactus grows on the cliffs",
    'we saw turks head cacti on middle caicos',
    'hang time on the trampoline park',
    'Dan B. picked up the snorkel gear',
    'dannys mom says hi',
    "Danny B's mom made lunch",
  ];

  it('has 20 innocent sentences', () => {
    expect(INNOCENT).toHaveLength(20);
  });

  it.each(INNOCENT)('goes: %s', (t) => {
    expect(namesNightlifeVenue(t)).toBe(false);
    expect(shortVenueFormIn(t)).toBeUndefined();
    expect(shortVenueFormIn(t, { memberNames: ['Danny'] })).toBeUndefined();
  });

  it('a story naming the alias outright is still held (unchanged, by design)', () => {
    expect(namesNightlifeVenue('the danny buoy fishing charter story was funny')).toBe(true);
  });
});

describe('T-310 the one-edit match never lands on an ordinary word (one guard)', () => {
  it.each([
    'danny buys the ice cream',
    "Jack's Shark tours",
    'Captain Oats',
    'Jacks Snack',
    'Bench Buggy',
    "turk's head cactus",
    'turks head cacti',
    "Turk's Heads cactus garden",
  ])('goes: %s', (t) => {
    expect(restrictedVenueIn(t)).toBeUndefined();
    expect(namesNightlifeVenue(t)).toBe(false);
  });

  it.each([
    "turk's head",
    'turks head brewery tour',
    'turks head beer',
    'danny buyos',
    'dany buoys',
  ])('still held: %s', (t) => {
    expect(restrictedVenueIn(t)).toBeDefined();
  });

  it('the guard', () => {
    expect(editLandsOnOrdinaryWord(['danny', 'buys'], ['danny', 'buoys'])).toBe(true);
    expect(editLandsOnOrdinaryWord(['dany', 'buoys'], ['danny', 'buoys'])).toBe(false);
    expect(editLandsOnOrdinaryWord(['dany', 'boys'], ['danny', 'buoys'], new Set(['boys']))).toBe(
      false,
    );
  });
});

describe('T-310 HangTime is an exact one-word alias', () => {
  it.each(['try HangTime on Long Bay tonight', 'hangtime is right on the beach', 'the HangTime'])(
    'held: %s',
    (t) => {
      expect(restrictedVenueIn(t)?.name).toBe('HangTime Beach Bar at H2O');
    },
  );

  it.each(['hang time on the trampoline', 'hangtimes', 'the kids had hang time at the park'])(
    'goes: %s',
    (t) => {
      expect(restrictedVenueIn(t)).toBeUndefined();
    },
  );
});

describe('T-310 the food-bar rule', () => {
  it.each([
    'Party Bar & Grill',
    'Late Night Bar & Grill',
    'After Dark Bar & Grill',
    'Reggae Bar & Grill',
    'Karaoke Bar & Grill',
    'Dance Bar & Grill',
    'Blu Bar & Grill',
    'Cielo Bar & Grill',
    'HangTime Bar & Grill',
    'Hang Time Bar & Grill',
    'Infiniti Bar & Grill',
    'Casablanca Bar & Grill',
    'Stingrays Bar & Grill',
  ])('%s, marked restaurant: a bar, dropped whole', (name) => {
    expect(foodBarName(name)).toBe(false);
    expect(placeKindOf(`${name}, Grace Bay, restaurant`).verdict).toBe('restricted');
  });

  it.each(['Salt Bar & Grill', 'Cabana Bar & Grill', 'Island Grill & Bar'])(
    '%s stays a food bar (text, no link)',
    (name) => {
      expect(foodBarName(name)).toBe(true);
      expect(placeKindOf(`${name}, Grace Bay, restaurant`).verdict).toBe('unknown');
    },
  );
});

describe('T-320 rides: a fare to the family’s resort (T-253 table)', () => {
  const trip = { city: 'Providenciales', countryCode: 'TC', timeZone: 'America/Grand_Turk' };
  const going = TCI.members.map((m) => ({ birthDate: m.birthDate! }));
  const now: IsoDateTime = '2026-06-22T15:00:00-04:00';
  const names = TCI.members.map((m) => m.displayName);

  it.each([
    '@trav how much is a taxi from the airport to grace bay club?',
    '@trav how much is a taxi from the airport to the grace bay club?',
    '@trav how much is a taxi from the airport to ocean club?',
    '@trav how much is a taxi from the airport to the ocean club?',
    '@trav how much is a taxi from the airport to ocean club west?',
  ])('%s: the Grace Bay row for the 4', (text) => {
    const ask = rideAskFor(text, names);
    expect(ask).toBeDefined();
    const out = rideTurnText(ask!, {
      trip,
      going,
      now,
      blockedPlace: (p) => familyBlockedDestination(p),
    });
    expect(out?.note).toBe('rides:fare');
    expect(out?.text).toMatch(/airport to Grace Bay for the 4 of you: typically \$56/u);
  });

  it('"to the ocean club bar" is blocked', () => {
    const ask = rideAskFor(
      '@trav how much is a taxi from the airport to the ocean club bar?',
      names,
    );
    expect(
      rideTurnText(ask!, { trip, going, now, blockedPlace: (p) => familyBlockedDestination(p) }),
    ).toBeUndefined();
  });
});

describe('SC-26 city rides call the shared destination check in an age-restricted group', () => {
  const trip = { city: 'Barcelona', countryCode: 'ES' };
  const now: IsoDateTime = '2026-12-19T15:00:00+01:00';
  /** A stand-in gazetteer entry whose alias reads as a bar (kind not nightlife). */
  const standIn: RidePlace = {
    ...BARCELONA_RIDES.places.find(
      (p) => p.id !== BARCELONA_RIDES.centreId && p.kind !== 'airport' && p.kind !== 'nightlife',
    )!,
    id: 'sc26_stand_in',
    name: 'Barceloneta Beach Bar',
    aliases: ['barceloneta beach bar'],
  };

  function withStandIn<T>(f: () => T): T {
    const city = BARCELONA_RIDES as { places: readonly RidePlace[] };
    const before = city.places;
    city.places = [...before, standIn];
    try {
      return f();
    } finally {
      city.places = before;
    }
  }

  it('the stand-in geocodes, and its name is a blocked destination', () => {
    expect(familyBlockedDestination('barceloneta beach bar')).toBe(true);
  });

  it('age-restricted: no ride line to or from it; an all-adult group still gets one', () => {
    withStandIn(() => {
      for (const text of [
        '@trav how much is a taxi from the airport to barceloneta beach bar?',
        '@trav how much is a taxi from barceloneta beach bar to the airport?',
      ]) {
        const ask = rideAskFor(text, [])!;
        expect(ask, text).toBeDefined();
        const input = { trip, now, goingCount: () => 4, askerAdult: true, lane: 'group' as const };
        expect(cityRideTurn(ask, { ...input, ageRestricted: true }), text).toBeUndefined();
        expect(cityRideTurn(ask, { ...input, ageRestricted: false }), text).toBeDefined();
      }
    });
  });
});

describe('T-320 placeMessages: a resort marked hotel gets its link; a reply with a bar beside it does not', () => {
  const opts = (s: ReturnType<typeof screenPlaceKinds>, ask: string) => ({
    city: 'Providenciales',
    maxLines: 4,
    maxChars: 279,
    members: [] as Member[],
    ageRestricted: true,
    linkable: s.linkable,
    ask,
    ownPlaces: TC,
  });

  it('linked', () => {
    const s = screenPlaceKinds(
      '[map: Grace Bay Club, Grace Bay, hotel]\ngrace bay club: on the beach',
      { ownPlaces: TC },
    );
    const out = placeMessages(s.text, opts(s, '@trav how far is grace bay club from the airport?'));
    expect(out?.join('\n')).toContain(`${MAPS_SEARCH_BASE}Grace+Bay+Club`);
    expect(out?.join('\n')).toContain('grace bay club: on the beach');
  });

  it('a lounge line in the block: no split, no link', () => {
    const s = screenPlaceKinds(
      '[map: Grace Bay Club, Grace Bay, hotel]\nthe lounge pours cocktails till late',
      { ownPlaces: TC },
    );
    const out = placeMessages(s.text, opts(s, '@trav where should we stay?'));
    expect((out ?? [s.text]).join('\n')).not.toContain(MAPS_SEARCH_BASE);
  });
});
