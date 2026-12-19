/**
 * SC-25 (SAFETY §2.7.1 E): prose that names a place the age rules dropped.
 * Unit tests of the name forms (`droppedPlaceForms`, `namesDroppedPlace`, the
 * SC-20 fold) and of `screenPlaceKinds` removing such lines. The loop tests
 * are in `droppedProse.loop.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { askVenueNames, droppedNameForms, screenPlaceKinds } from './maps.js';
import { refersToDroppedPlaces } from './leftovers.js';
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
      'the airport is about 15 min by taxi from the hotel.\n[map: Danny Buoys, Grace Bay, bar]\ndanny buoys: rum punch on the way back',
    );
    expect(s.text).toBe('the airport is about 15 min by taxi from the hotel.');
    expect(s.proseRemoved).toBe(0);
    expect(s.droppedPlaces).toEqual(['Danny Buoys, Grace Bay, bar']);
  });

  it('T-365 (changed from T-294): a line with no subject of its own goes with the dropped place', () => {
    const s = screenPlaceKinds(
      'about 15 min by taxi from the hotel.\n[map: Danny Buoys, Grace Bay, bar]\ndanny buoys: rum punch on the way back',
    );
    expect(s.text).toBe('');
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
    // T-314 item 1 (changed): 'back at Seven Stars by 9' is held now (a lodging's name, below)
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
    // (T-314 item 1, changed: 'ocean club is our hotel' is held now, below)
    ['Ocean Club Bar', 'the pool at ocean club is warm', { kept: ['Ocean Club'] }],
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
    ['Sunset', 'dinner at Sunset, then home'],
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
    // T-314 item 1 (changed): 'back at Seven Stars by 9' is held now (below)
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
    // T-311 (changed): "tonight" alone is no longer enough for an area ("busy" is no nightlife word)
    expect(named('Grace Bay Bar', 'grace bay is busy tonight')).toBe(false);
    expect(named('Grace Bay Bar', 'grace bay is lively tonight')).toBe(true);
  });

  it('T-311 (changed): the old over-hold "sunset is at 7:45 tonight" is the sky now, and goes', () => {
    expect(named('Sunset', 'sunset is at 7:45 tonight')).toBe(false);
    // with a nightlife or drink word it is still held
    expect(named('Sunset', 'sunset is at 7:45 tonight, rum punch on the deck')).toBe(true);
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

describe('T-311 item 1: list and coordinator frames hold an everyday-named dropped bar', () => {
  const tci: DroppedNameContext = { exclude: ['Lily', 'Henry', 'Dana', 'Sam', 'Jo'] };
  it.each<[string, string]>([
    ['Coco Bar', 'we could do coco'],
    ['Coco Bar', 'coco after dinner'],
    ['Coco Bar', 'book coco'],
    ['Coco Bar', 'my pick is coco'],
    ['Coco Bar', 'love coco'],
    ['Coco Bar', 'pizza or coco'],
    ['Coco Bar', 'dinner then coco'],
    ['Coco Bar', 'pizza and coco after'],
    ['Coco Bar', 'aziza, coco, or da conch shack'],
    ['Coco Bar', 'coco? yes'],
    ['Coco Bar', 'coco, 5 min away'],
    ['Coco Bar', 'coco, right on the water, is perfect'],
    ['Coco Bar', 'coco serves food till late'],
    ['Coco Bar', 'the cocos are fun'],
    ['Coco Bar', 'near coco there is a beach'],
    ['Coco Bar', 'back to coco'],
    ['Coco Bar', 'aziza / coco'],
    ['Coco Bar', 'coco & grace bay club'],
    ['Coco Bar', 'grace bay club or coco'],
    ['Coco Bar', 'coco pours a mean punch'],
    ['Coco Bar', 'coco plays reggae'],
    ['Blue', 'we could do blue'],
    ['Blue', 'blue serves food'],
    ['Seven', 'seven, on the beach'],
    ['Seven', 'dinner then seven'],
    ['Somewhere Bar', 'pizza or somewhere'],
  ])('dropped %j: %j is held', (name, text) => {
    expect(named(name, text, tci)).toBe(true);
  });

  it.each<[string, string]>([
    ['Coco Bar', 'coco bistro is great for dinner with the kids'],
    ['Coco Bar', 'coconut water and fresh fish'],
    ['Coco Bar', 'the coco palms by the pool'],
    ['Coco Bar', 'love coco bistro'],
    ['Coco Bar', 'pizza or coco bistro'],
    ['Lily Pad Bar', 'pizza or lily'],
    ['Lily Pad Bar', 'lily, are you coming?'],
  ])('dropped %j: %j goes', (name, text) => {
    expect(named(name, text, tci)).toBe(false);
  });
});

describe('T-311 item 2: time, count, colour, sky and surface readings go', () => {
  it.each<[string, string]>([
    ['Seven', 'meet at seven'],
    ['Seven', 'dinner at seven tonight'],
    ['Seven', 'check out at seven'],
    ['Seven', 'seven is too early for dinner'],
    ['Seven', 'seven of us'],
    ['Seven', 'between six and seven'],
    ['Seven', 'seven or eight of us'],
    ['Seven', "seven o'clock works"],
    ['Seven Stars Bar', 'meet at seven'],
    ['Blue', 'the water is blue tonight'],
    ['Blue', 'blue is her favourite colour'],
    ['Blue', 'blue will look great in the photos'],
    ['Blue', 'turquoise and blue'],
    ['Sunset', 'sunset was amazing'],
    ['Sunset', 'catch the sunset tonight'],
    ['Sunset', 'sunset tonight is at 7:45'],
    ['Sunset', 'the sunsets here are amazing'],
    ['Sunset', 'dinner at sunset'],
    ['Sunset', 'back by sunset'],
    ['The Deck', 'the deck is shaded'],
    ['The Deck', 'the deck has chairs'],
    ['The Deck', 'the deck has plenty of shade'],
    ['Somewhere Bar', 'somewhere is better than nowhere'],
    ['Grace Bay Bar', 'grace bay is lovely tonight'],
    ['Grace Bay Bar', 'grace bay is busy tonight'],
  ])('dropped %j: %j goes', (name, text) => {
    expect(named(name, text)).toBe(false);
  });

  it.each<[string, string]>([
    // the readings never cover the venue uses
    ['Seven', 'seven is open till 2'],
    ['Seven', 'we loved Seven'],
    ['Seven', 'dinner at Seven, then home'],
    ['Blue', 'blue is a great spot'],
    ['Blue', 'we loved Blue last night'],
    ['Blue', 'the blue bar by the water'],
    ['Sunset', 'meet at the sunset at 6'],
    ['Sunset', 'try the Sunset lounge'],
    ['Sunset', 'sunset has the best views, go around 6'],
    ['The Deck', 'the deck opens at 5, great views'],
    ['The Deck', 'meet at The Deck'],
    ['Somewhere Bar', 'somewhere is lovely tonight'],
    // both readings fit: held when a nightlife or drink word is in the sentence
    ['Seven', 'meet at seven for drinks'],
    ['Seven', 'seven is too early for cocktails'],
    ['Blue', 'the water is blue tonight, great music too'],
    ['Sunset', 'catch the sunset tonight with a rum punch'],
    ['The Deck', 'the deck is shaded, happy hour from 5'],
    ['Somewhere Bar', 'somewhere is better than nowhere for a beer'],
    ['Grace Bay Bar', 'grace bay is lively tonight'],
    ['Grace Bay Bar', 'grace bay has drinks and music'],
  ])('dropped %j: %j is held', (name, text) => {
    expect(named(name, text)).toBe(true);
  });
});

describe('T-311 item 3: the venues an ask names (askVenueNames)', () => {
  const MEMBERS = ['Mom', 'Dad', 'Dean', 'Lily'];
  it.each<[string, boolean, readonly string[]]>([
    ['@trav is danny buoys any good?', true, ['Danny Buoy’s']],
    ['@trav is coco bar any good?', true, ['coco bar']],
    ['@trav how far is sharkbite bar from the villa?', true, ['sharkbite bar']],
    ['@trav how far is the rum shack from the villa?', true, []],
    ['@trav is that irish pub open?', true, []],
    ['@trav any good bars tonight?', false, []],
    ['@trav how much is the casino night', false, []],
    ['@trav is the kids club open?', false, []],
    ['@trav juice bar near the beach?', false, []],
    ['@trav how far is grace bay club from the airport?', false, []],
    ['@trav what time is sunset?', false, []],
  ])('%j: named %s, names %j', (ask, named, names) => {
    const v = askVenueNames(ask, { memberNames: MEMBERS, ownPlaces: ['grace bay club'] });
    expect(v.named).toBe(named);
    expect(v.names).toEqual(names);
  });
});

describe('T-381: a leftover line about the dropped places, together or by pronoun', () => {
  it.each([
    'both are lively tonight',
    'both are lively tonight:',
    'either is a good pick for tonight.',
    'all three do live music',
    'they fill up after 9',
    'these get busy late',
    'those two are the liveliest',
    'each has a dance floor',
    'the first one is quieter',
    'the second one does a happy hour',
    'neither takes reservations',
    'go early, both fill up fast',
    '- both are walkable from the villa',
    'Both are lively tonight',
    // SC-51 r1
    'the two of them are lively:',
    'the three of them stay open',
    'the pair are lively:',
    'one of them is lively:',
    "love 'em both",
    'em both have a dance floor',
    'any of those works',
    'any of them is fine',
  ])('%j refers to them with no place of its own', (line) => {
    expect(refersToDroppedPlaces(line)).toBe(true);
  });

  it.each([
    'the airport is 15 min away',
    'the beach is about 15 min by taxi from the hotel.',
    'aziza and da conch shack are both great with kids',
    'both of you will love the sunset at the beach',
    'either way, book ahead',
    'the first night is the fish fry',
    'the beach is calm, they have umbrellas',
    'they say the water is warm',
  ])('%j still goes (its own subject, or not about places)', (line) => {
    expect(refersToDroppedPlaces(line)).toBe(false);
  });

  it('a line naming a kept place goes', () => {
    expect(refersToDroppedPlaces('both are great, aziza more so', (l) => /aziza/u.test(l))).toBe(
      false,
    );
    expect(refersToDroppedPlaces('one of them is aziza', (l) => /aziza/u.test(l))).toBe(false);
  });

  const BARS =
    "[map: Danny Buoy's, Grace Bay Road, bar]\ndanny buoy's: irish pub with live music\n[map: Infiniti Bar, Grace Bay Club, bar]\ninfiniti bar: cocktails at sunset";
  it.each([
    'both are lively tonight:',
    'both are lively tonight',
    'either is a fun one tonight',
    'they both have live music',
    'all three get going after 9',
  ])('screenPlaceKinds: %j over two dropped bars is removed (nothing left)', (lead) => {
    const out = screenPlaceKinds(`${lead}\n${BARS}`);
    expect(out.dropped).toBe(2);
    expect(out.text.trim()).toBe('');
  });

  it('screenPlaceKinds: with a kept place, the line naming it and its own lines stay', () => {
    const out = screenPlaceKinds(
      `both are lively tonight\n[map: Aziza, Grace Bay, restaurant]\naziza: on the water, they do a kids menu\nthe airport is 15 min away\nboth the fish and the conch are great\n${BARS}`,
    );
    // the kept marker keeps its place, not the kind (as before T-381); SC-51 r1: the rule never
    // applies inside the kept place's own block
    expect(out.text.split('\n')).toEqual([
      '[map: Aziza, Grace Bay]',
      'aziza: on the water, they do a kids menu',
      'the airport is 15 min away',
      'both the fish and the conch are great',
    ]);
  });

  it('screenPlaceKinds: nothing dropped, nothing removed', () => {
    const text =
      'both are great with kids\n[map: Aziza, Grace Bay, restaurant]\naziza: on the water';
    expect(screenPlaceKinds(text).text).toBe(
      'both are great with kids\n[map: Aziza, Grace Bay]\naziza: on the water',
    );
  });
});

describe('T-314 item 1: a dropped name that IS a lodging is excused only by "the pool / the beach / our room at …"', () => {
  it.each<[string, string, DroppedNameContext?]>([
    // changed from SC-25 r2 flaw 2 (they went before T-314)
    ['Seven Stars Bar', 'back at Seven Stars by 9'],
    ['Ocean Club Bar', 'ocean club is our hotel', { kept: ['Ocean Club'] }],
    // the review's repro
    ['Seven Stars Bar', 'head to seven stars tonight'],
    ['Seven Stars Bar', 'seven stars has a great kids club'],
    // the group's own lodging sharing the bar's name
    [
      'Coral Palms Bar',
      'coral palms is lovely tonight',
      { kept: ['Coral Palms'], lodgings: ['Coral Palms'] },
    ],
  ])('dropped %j: %j is held', (name, text, ctx) => {
    expect(named(name, text, ctx)).toBe(true);
  });

  it.each<[string, string, DroppedNameContext?]>([
    ['Seven Stars Bar', 'the pool at seven stars opens at 8'],
    ['Seven Stars Bar', 'the beach at Seven Stars is calm in the morning'],
    ['Seven Stars Bar', 'our room at seven stars has two beds'],
    [
      'Coral Palms Bar',
      'the pool at coral palms is heated',
      { kept: ['Coral Palms'], lodgings: ['Coral Palms'] },
    ],
    // a first word alone is not the lodging: the T-311 tie-break still decides it
    ['Seven Stars Bar', 'meet at seven for dinner'],
  ])('dropped %j: %j goes', (name, text, ctx) => {
    expect(named(name, text, ctx)).toBe(false);
  });
});

describe('T-314 items 1 and 2: venue words in the tie-break, more frames', () => {
  const tci: DroppedNameContext = { exclude: ['Lily', 'Henry', 'Dana', 'Sam', 'Jo'] };

  it.each<[string, string]>([
    // item 1: spot, place, the move, vibe, "head to" read it as a venue
    ['Blue', 'blue is her favourite spot'],
    ['Blue', 'blue is the move tonight'],
    ['Blue', 'blue has the best vibe'],
    ['Grace Bay Bar', 'grace bay is the spot tonight'],
    ['Seven', 'seven at seven'],
    ['Seven Stars Bar', 'head to seven stars tonight'],
    // item 2: frames
    ['Coco Bar', 'coco > the others'],
    ['Coco Bar', 'coco or bust'],
    ['Coco Bar', 'how about coco'],
    ['Coco Bar', 'everyone likes coco'],
    ['Coco Bar', 'coco: 5 min'],
    ['Coco Bar', 'coco - 5 min'],
    ['Coco Bar', 'coco (5 min)'],
    ['Somewhere Bar', 'then somewhere for drinks'],
  ])('dropped %j: %j is held', (name, text) => {
    expect(named(name, text, tci)).toBe(true);
  });

  it.each<[string, string]>([
    // controls for item 1
    ['Blue', 'blue is her favourite colour'],
    ['Grace Bay Bar', 'grace bay is lovely tonight'],
    ['Seven', 'meet at seven'],
    ['Seven Stars Bar', 'the pool at seven stars opens at 8'],
    // item 2: the one false hold the review found, and controls
    ['Somewhere Bar', 'then somewhere for lunch'],
    ['Somewhere Bar', 'somewhere else maybe'],
    ['Coco Bar', 'coco bistro: 5 min'],
    ['Coco Bar', 'how about coco bistro for lunch'],
    ['Coco Bar', 'coconut water for the kids'],
    ['Coco Bar', 'everyone likes coco bistro'],
  ])('dropped %j: %j goes', (name, text) => {
    expect(named(name, text, tci)).toBe(false);
  });
});

describe('T-364 r1 #5: the own stay (or a bundled resort) whose bar was dropped', () => {
  const own: DroppedNameContext = {
    exclude: ['Lily', 'Dean'],
    kept: ['Seven Stars'],
    lodgings: ['Seven Stars'],
    stays: ['Seven Stars'],
  };
  const resort: DroppedNameContext = { stays: ['Grace Bay Club', 'Ocean Club'] };

  it.each<[string, string, DroppedNameContext]>([
    ['Seven Stars Bar', 'seven stars has a kids club', own],
    ['Seven Stars Bar', 'breakfast at seven stars is great', own],
    ['Seven Stars Bar', 'back at seven stars by 9', own],
    ['Seven Stars Bar', 'the pool at seven stars opens at 8', own],
    ['Seven Stars Bar', 'breakfast at seven stars at 9am', own],
    ['Grace Bay Club Lounge', 'grace bay club has a quiet pool', resort],
    ['Grace Bay Club Lounge', 'back at grace bay club by 9', resort],
    // the stay with its stay word: "Seven Stars Resort" holds "Seven Stars Bar"
    ['Seven Stars Bar', 'seven stars has a kids club', { stays: ['Seven Stars Resort'] }],
  ])('dropped %j: %j goes (the stay)', (name, text, ctx) => {
    expect(named(name, text, ctx)).toBe(false);
  });

  it.each<[string, string, DroppedNameContext]>([
    ['Seven Stars Bar', 'seven stars bar is open', own],
    ['Seven Stars Bar', 'the bar at seven stars', own],
    ['Seven Stars Bar', 'seven stars tonight for drinks', own],
    ['Seven Stars Bar', 'seven stars is lively tonight', own],
    // r2 #3 (changed from r1): tonight, the spot, the move, gets going, after dark, a night hour
    ['Seven Stars Bar', 'head to seven stars tonight', own],
    ['Seven Stars Bar', 'seven stars is the spot tonight', own],
    ['Seven Stars Bar', 'seven stars is the move', own],
    ['Seven Stars Bar', 'seven stars gets going after 10', own],
    ['Seven Stars Bar', 'seven stars after dark', own],
    ['Seven Stars Bar', 'back at seven stars at 11pm', own],
    ['Seven Stars Bar', 'seven stars until 1am', own],
    ['Grace Bay Club Lounge', 'grace bay club is the spot after dark', resort],
    ['Grace Bay Club Lounge', 'grace bay club lounge is open late', resort],
    ['Grace Bay Club Lounge', 'grace bay club tonight for cocktails', resort],
    // not the group's own stay and not bundled: the stricter T-314 item 1 rule stays
    ['Seven Stars Bar', 'head to seven stars tonight', {}],
    ['Seven Stars Bar', 'back at Seven Stars by 9', {}],
  ])('dropped %j: %j is held', (name, text, ctx) => {
    expect(named(name, text, ctx)).toBe(true);
  });

  it('a stay name followed by more than bar words is not its bar ("Seven Stars Beach Bar" is not excused by "Seven Stars Beach")', () => {
    // "seven stars beach bar": the stay "Seven Stars" + "beach bar" (beach is no bar word): no excuse
    expect(named('Seven Stars Beach Bar', 'head to seven stars beach tonight', own)).toBe(true);
  });
});
