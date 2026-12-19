/**
 * SC-25 (SAFETY §2.7.1 E): prose that names a place the age rules dropped.
 * Unit tests of the name forms (`droppedPlaceForms`, `namesDroppedPlace`, the
 * SC-20 fold) and of `screenPlaceKinds` removing such lines. The loop tests
 * are in `droppedProse.loop.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { droppedNameForms, screenPlaceKinds } from './maps.js';
import {
  droppedPlaceForms,
  namesDroppedPlace,
  NO_DROPPED_FORMS,
  venueVariants,
  type DroppedNameContext,
} from './restrictedVenues.js';

const named = (name: string, text: string, ctx: DroppedNameContext = {}): boolean =>
  namesDroppedPlace(text, droppedPlaceForms(name, ctx));

describe('SC-25 name forms of a dropped place', () => {
  it.each([
    'cielo for sunset',
    "cielo's terrace",
    'CIELO at sunset',
    'Ciélo for sunset',
    'the Cielo for sunset',
    'Ciеlo for sunset', // Cyrillic е (U+0435)
    'Сielo for sunset', // Cyrillic С (U+0421)
    'cie​lo for sunset', // zero-width space
    'Cielo’s, then dinner', // curly apostrophe
  ])('"Cielo" is named by %j', (text) => {
    expect(named('Cielo', text)).toBe(true);
  });

  it.each(['cielito lindo', 'el cielo azul', 'sky high'])(
    '"Cielo" is named by %j only as a whole word',
    (text) => {
      expect(named('Cielo', text)).toBe(text === 'el cielo azul');
    },
  );

  it('a one-word name kept off the global list (NOT_ALONE) is still matched when it is the dropped name', () => {
    expect(venueVariants('Cielo')).toEqual([]); // the global list never holds a bare "cielo"
    expect(named('Cielo', 'cielo is right on the beach')).toBe(true);
    expect(named('Blu', 'blu has a nice view')).toBe(true);
    expect(named('Blu', 'the blue water at the reef')).toBe(false);
  });

  it.each([
    ["Danny Buoy's", true],
    ['danny buoys', true],
    ["Danny B's", true],
    ['danny bs', true],
    ['Danny Buoy', true],
    ['danny said hi', false],
    ['ask danny', false],
    ['danny boy', false],
  ] as const)('"Danny Buoy’s" in %j: %s', (text, want) => {
    expect(named('Danny Buoy’s', text)).toBe(want);
  });

  it('a distinctive first word stands for the name; an everyday or first-name one never does', () => {
    expect(named('Cielo Rooftop', 'cielo for sunset')).toBe(true);
    expect(named('Infiniti Bar', 'infiniti is pricey')).toBe(true);
    expect(named('Casablanca Casino', 'casablanca after dinner')).toBe(true);
    expect(named('Mudslide Lounge', 'mudslides for the adults')).toBe(true);
    // the choice: a first word that is a common word gives only the full name
    expect(named('Pink Bar', 'the pink sand at the beach')).toBe(false);
    expect(named('Pink Bar', 'Pink Bar has a great view')).toBe(true);
    expect(named('Pink Bar', "pink bar's deck")).toBe(true);
    expect(named('Sunset Rooftop', 'sunset at the beach')).toBe(false);
    expect(named('Blue Water Lounge', 'blue water and white sand')).toBe(false);
    expect(named('Blue Water Lounge', 'blue water lounge at 5')).toBe(true);
    expect(named('The Beach Shack', 'the beach is lovely')).toBe(false);
    expect(named("Jack's Shack", 'jack is coming')).toBe(false);
    expect(named("Noah's Ark", 'noah is here')).toBe(false);
    expect(named('Turks Head Brewery', 'turks and caicos')).toBe(false);
  });

  it('a member name is never read alone as the dropped place', () => {
    expect(named('Henry Rooftop', 'henry for sunset')).toBe(true);
    expect(named('Henry Rooftop', 'henry for sunset', { exclude: ['Henry'] })).toBe(false);
    expect(named('Henry Rooftop', 'henry rooftop for sunset', { exclude: ['Henry'] })).toBe(true);
  });

  it('a name shorter than 3 letters gives no form; an "a" or "i" initial is not used', () => {
    expect(droppedPlaceForms('Zo')).toEqual(NO_DROPPED_FORMS);
    expect(named('Danny Apple', 'ask danny a question')).toBe(false);
  });

  it('droppedNameForms reads the name part of a marker place (name, area, kind)', () => {
    const forms = droppedNameForms(['Cielo, Grace Bay, bar', 'Pink Bar, Grace Bay, bar']);
    expect(namesDroppedPlace('cielo first', forms)).toBe(true);
    expect(namesDroppedPlace('grace bay is lovely', forms)).toBe(false);
    expect(namesDroppedPlace('pink sand', forms)).toBe(false);
  });
});

describe('SC-25 screenPlaceKinds removes surviving lines that name a dropped place', () => {
  it('the mixed repro: the opener naming the bar goes; the kept place and its line stay', () => {
    const s = screenPlaceKinds(
      'cielo for sunset, then Aziza for dinner:\n[map: Aziza, Grace Bay, restaurant]\ngreat with kids\n[map: Cielo, Grace Bay, bar]\nsunset views over the water',
    );
    expect(s.text).toBe('[map: Aziza, Grace Bay]\ngreat with kids');
    expect(s.dropped).toBe(1);
    expect(s.droppedPlaces).toEqual(['Cielo, Grace Bay, bar']);
    expect(s.proseRemoved).toBe(1);
    expect(s.linkable('Aziza, Grace Bay')).toBe(true);
  });

  it('all dropped: the prose naming it goes too; nothing is left', () => {
    const s = screenPlaceKinds(
      'cielo is right on the beach, lovely at sunset with the kids.\n[map: Cielo, Grace Bay, bar]\nsunset views',
    );
    expect(s.text).toBe('');
    expect(s.proseRemoved).toBe(1);
  });

  it('T-294 unchanged: prose that names no dropped place still goes', () => {
    const s = screenPlaceKinds(
      'about 15 min by taxi from the hotel.\n[map: Danny Buoys, Grace Bay, bar]\ndanny buoys: rum punch on the way back',
    );
    expect(s.text).toBe('about 15 min by taxi from the hotel.');
    expect(s.proseRemoved).toBe(0);
    expect(s.droppedPlaces).toEqual(['Danny Buoys, Grace Bay, bar']);
  });

  it('a line after the dropped block, or between kept blocks, naming it is removed', () => {
    const s = screenPlaceKinds(
      [
        'two for tonight:',
        '[map: Aziza, Grace Bay, restaurant]',
        'great with kids, and right by Cielo',
        '[map: Cielo, Grace Bay, bar]',
        'sunset views',
        '[map: Coco Bistro, Grace Bay, restaurant]',
        'dinner under the palms',
        "skip cielo's if it's busy",
      ].join('\n'),
    );
    expect(s.text).toBe(
      'two for tonight:\n[map: Aziza, Grace Bay]\n[map: Coco Bistro, Grace Bay]\ndinner under the palms',
    );
    expect(s.proseRemoved).toBe(2);
  });

  it('positional words outside the dropped block are not read (only its own block goes)', () => {
    const s = screenPlaceKinds(
      '[map: Cielo, Grace Bay, bar]\nthe second one is a bar\n[map: Aziza, Grace Bay, restaurant]\nthat one is great with kids',
    );
    expect(s.text).toBe('[map: Aziza, Grace Bay]\nthat one is great with kids');
  });

  it('a kept marker line keeps its marker and loses the words naming the dropped place', () => {
    const s = screenPlaceKinds(
      '[map: Cielo, Grace Bay, bar]\nsunset views\n[map: Aziza, Grace Bay, restaurant] next door to cielo\ngreat with kids',
    );
    expect(s.text).toBe('[map: Aziza, Grace Bay]\ngreat with kids');
    expect(s.proseRemoved).toBe(1);
  });

  it('a kept place whose own name names the dropped one is dropped with its block', () => {
    const s = screenPlaceKinds(
      '[map: Cielo, Grace Bay, bar]\nsunset views\n[map: Cielo Terrace, Grace Bay, restaurant]\nlunch\n[map: Aziza, Grace Bay, restaurant]\ngreat with kids',
    );
    expect(s.text).toBe('[map: Aziza, Grace Bay]\ngreat with kids');
    expect(s.dropped).toBe(2);
    expect(s.droppedPlaces).toEqual(['Cielo, Grace Bay, bar']);
  });

  it('only the restricted places on a dropped line are named as dropped', () => {
    const s = screenPlaceKinds(
      'aziza or blu:\n[map: Aziza, Grace Bay, restaurant] or [map: Blu, Grace Bay, bar]\nboth by the water',
    );
    expect(s.droppedPlaces).toEqual(['Blu, Grace Bay, bar']);
    expect(s.text).toBe('');
  });

  it('member names are not read alone (exclude)', () => {
    const reply = 'henry, this is for you:\n[map: Henry Rooftop, Grace Bay, bar]\nsunset views';
    expect(screenPlaceKinds(reply).text).toBe('');
    expect(screenPlaceKinds(reply, { exclude: ['Henry'] }).text).toBe('henry, this is for you:');
  });

  it('nothing dropped: the text is unchanged and nothing is counted', () => {
    const reply = 'two for lunch:\n[map: Aziza, Grace Bay, restaurant]\ngreat with kids';
    const s = screenPlaceKinds(reply);
    expect(s.text).toBe('two for lunch:\n[map: Aziza, Grace Bay]\ngreat with kids');
    expect(s.droppedPlaces).toEqual([]);
    expect(s.proseRemoved).toBe(0);
  });
});

describe('SC-25 r2 flaw 2: tight forms (an area, an everyday word, the lodging, a kept place)', () => {
  it.each<[string, string, DroppedNameContext?]>([
    ['Grace Bay Bar', 'grace bay beach is the best for the kids'],
    ['Grace Bay Bar', 'grace is coming too'],
    ['Turtle Cove Bar', 'turtle cove marina has the boats'],
    ['Turtle Cove Bar', 'we saw turtles at the reef'],
    ['Chalk Sound Bar', 'chalk sound is so turquoise'],
    ['Leeward Lounge', 'leeward is quiet in the morning'],
    ['Providenciales Pub', 'providenciales is the main island'],
    ['Seven Stars Bar', 'back at Seven Stars by 9'],
    ['Seven Stars Bar', 'seven of us for dinner'],
    ['Somewhere Bar', 'lunch somewhere quiet?'],
    ['Coco Bar', 'Coco Bistro for dinner, kids love it'],
    ['Coco Bar', 'coco bay is a nice name'],
    ['Blue', 'the water is so blue'],
    ['Blue', 'blue water and white sand at the reef'],
    ['Sunset', 'great spot to watch the sunset'],
    ['The Deck', 'lunch on the deck by the pool'],
    ['Infiniti', 'the infinity pool is warm'],
    // the group's lodging and the reply's kept place: their first word never stands alone
    ['Ocean Club Bar', 'ocean club is our hotel', { kept: ['Ocean Club'] }],
    ['Aziza Lounge', 'aziza for dinner', { kept: ['Aziza'] }],
    // the marker's own area or a trip area
    ['Bambooz Bar', 'bambooz is great', { areas: ['Bambooz Plaza'] }],
  ])('dropped %j: %j goes', (name, text, ctx) => {
    expect(named(name, text, ctx)).toBe(false);
  });

  it.each<[string, string]>([
    ['Grace Bay Bar', 'Grace Bay Bar is lively'],
    ['Grace Bay Bar', 'grace bay bars are busy'],
    ['Seven Stars Bar', 'seven stars bar for sunset'],
    ['Blue', 'we loved Blue last night'],
    ['Blue', 'a short walk to blue'],
    ['Blue', 'the blue bar by the water'],
    ['Sunset', 'meet at the sunset at 6'],
    ['Sunset', 'try the Sunset lounge'],
    ['The Deck', 'meet at The Deck'],
    ['The Deck', 'the kids loved The Deck'],
    ['Bambooz Bar', 'bambooz is great'],
  ])('dropped %j: %j is held', (name, text) => {
    expect(named(name, text)).toBe(true);
  });
});

describe('SC-25 r2 flaw 3: spaced, hyphenated, split, misspelt and handle forms', () => {
  it.each([
    'c i e l o is right on the beach',
    'ci-elo is right on the beach',
    'cie\nlo is right on the beach',
    'ci.elo for sunset',
    'check @cielotci on insta',
    'tag #cielo_sunsets',
  ])('"Cielo" is named by %j', (text) => {
    expect(named('Cielo', text)).toBe(true);
  });

  it('description only names no place: "the rooftop spot at Ports of Call plaza" goes', () => {
    expect(named('Cielo', 'the rooftop spot at Ports of Call plaza')).toBe(false);
  });

  it('the squeeze never joins ordinary words, and starts and ends on a word', () => {
    expect(named('Island Bar', 'this is land we own')).toBe(false); // full name only (island is everyday)
    expect(named('Island', 'this is land we own')).toBe(false);
    expect(named('Cielo', 'facie loop')).toBe(false); // starts mid-word
    expect(named('Cielo', 'cielotci on insta')).toBe(false); // ends mid-word, no handle mark
    expect(named('Danny Buoy’s', 'danny-buoys tonight')).toBe(true);
    expect(named('Danny Buoy’s', 'dannybuoys tonight')).toBe(true);
  });

  it('one edit: a name of 6+ letters, never landing on an ordinary word', () => {
    expect(named('Bambooz', 'bamboz is great')).toBe(true);
    expect(named('Cielo', 'cielos')).toBe(true); // the plain trailing-s form
    expect(named('Coco Bar', 'coco car')).toBe(false); // the edit lands on "car"
    expect(named('Blu', 'blue')).toBe(false);
  });
});

describe('SC-25 round 3 flaw 1: an everyday, area or first-word form used as a venue', () => {
  const tci: DroppedNameContext = { exclude: ['Lily', 'Henry', 'Dana', 'Sam', 'Jo'] };
  it.each<[string, string]>([
    ['Coco Bar', 'coco is fun tonight'],
    ['Coco Bar', 'try coco, it opens at 9'],
    ['Coco Bar', "coco's has the best rum punch"],
    ['Coco Bar', 'head to coco after dinner'],
    ['Coco Bar', 'meet at coco at 9'],
    ['Coco Bar', 'COCO for the adults'],
    ['Turtle Cove Bar', "turtle's is lively tonight"],
    ['Turtle Cove Bar', 'turtle cove is lively tonight'],
    ['Seven', 'seven is open till 2'],
    ['Blue', 'blue is a great spot'],
    ['Blue', 'BLUE tonight, the kids will love it'],
    ['Sunset', 'sunset has the best views, go around 6'],
    ['The Deck', 'the deck opens at 5, great views'],
    ['Somewhere Bar', 'somewhere is lovely tonight'],
    ['Somewhere Bar', 'check out somewhere, great music'],
    ['Lily Pad Bar', 'try lily, it opens at 9'],
    ['Lily Pad Bar', 'lily pad is lively tonight'],
  ])('dropped %j: %j is held', (name, text) => {
    expect(named(name, text, tci)).toBe(true);
  });

  it.each<[string, string]>([
    ['Somewhere Bar', 'somewhere quiet for lunch'],
    ['The Deck', 'the deck of the glass bottom boat is shaded'],
    ['Lily Pad Bar', 'lily will love the beach'],
    ['Lily Pad Bar', "lily's mum says hi"],
    ['Coco Bar', 'coco bistro is great for dinner with the kids'],
    ['Coco Bar', 'dinner at Coco Bistro, the kids love it'],
    ['Turtle Cove Bar', 'the kids can see a turtle at the reef'],
    ['Turtle Cove Bar', 'turtle cove has a nice marina walk'],
    ['Seven', 'seven of us fit in the van'],
    ['Seven', 'the pool at Seven Stars opens at 8'],
    ['Seven Stars Bar', 'the pool at Seven Stars opens at 8'],
    ['Seven Stars Bar', 'back at Seven Stars by 9'],
    ['Blue', 'blue hills has a fish fry'],
    ['Blue', 'the water is so blue at Grace Bay'],
    ['Grace Bay Bar', 'grace bay beach is the best for the kids'],
    ['Grace Bay Bar', 'the water is so blue at Grace Bay'],
    ['Grace Bay Bar', 'grace bay is gorgeous this morning'],
    ['The Beach Shack', 'the beach is lovely'],
  ])('dropped %j: %j goes', (name, text) => {
    expect(named(name, text, tci)).toBe(false);
  });

  it('a bare area held only with a nightlife word: "turtle cove" after a dropped Turtle Cove Bar', () => {
    expect(named('Turtle Cove Bar', 'turtle cove is lively tonight')).toBe(true);
    expect(named('Turtle Cove Bar', 'turtle cove has drinks and music')).toBe(true);
    expect(named('Turtle Cove Bar', 'turtle cove has a nice marina walk')).toBe(false);
    expect(named('Grace Bay Bar', 'grace bay is busy tonight')).toBe(true);
  });

  it('documented over-hold: "sunset is at 7:45 tonight" after a dropped "Sunset"', () => {
    expect(named('Sunset', 'sunset is at 7:45 tonight')).toBe(true);
  });
});

describe('SC-25 round 3 flaw 2: one edit needs 6+ letters and no capitalised outside word; no squeeze across a hyphen to an ordinary word', () => {
  it.each(['Chelo will pick you up', 'the celo bus leaves at 5', 'the bus goes via ciel road'])(
    'dropped "Cielo": %j goes',
    (text) => {
      expect(named('Cielo', text)).toBe(false);
    },
  );

  it('accepted: "ceilo is right on the beach" goes offline now (5 letters, no one-edit match)', () => {
    expect(named('Cielo', 'ceilo is right on the beach')).toBe(false);
  });

  it('the name itself stays held: "Cielo-blue water", "cie lo means sky"', () => {
    expect(named('Cielo', 'Cielo-blue water')).toBe(true);
    expect(named('Cielo', 'cie lo means sky')).toBe(true);
  });

  it('one edit skips a capitalised mid-sentence word unless it is in the reply’s markers', () => {
    expect(named('Bambooz', 'dinner then Bamboz')).toBe(false);
    expect(named('Bambooz', 'dinner then bamboz')).toBe(true);
    expect(named('Bambooz', 'Bamboz is great')).toBe(true); // sentence start
    expect(
      namesDroppedPlace('dinner then Bamboz', {
        ...droppedPlaceForms('Bambooz'),
        markerWords: ['bamboz'],
      }),
    ).toBe(true);
  });

  it('the squeeze never crosses a hyphen joined to an ordinary word', () => {
    expect(named('Sunzee', 'sun-zee views')).toBe(false); // "sun" is ordinary
    expect(named('Sunzee', 'sun zee views')).toBe(true); // spaced, not hyphen-joined
    expect(named('Cielo', 'ci-elo is right on the beach')).toBe(true);
  });
});
