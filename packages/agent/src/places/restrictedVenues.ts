/**
 * SC-20 (SAFETY §2.7.1 E): bundled lists of real venues that are primarily a
 * bar, pub, nightclub, casino, brewery, distillery or liquor store, keyed by
 * the trip's ISO country code. Pure data plus a matcher.
 *
 * Why: in a family-mode group a place gets a maps or directions link only
 * when its kind is family-safe, and the kind is the model's own word. A bar
 * the model calls a `restaurant` ("[map: Danny Buoy's, Grace Bay,
 * restaurant]") would get a link to a pub in a chat with a 14-year-old. The
 * bundled ticket inventories list only fictional and Barcelona/Lisbon venues,
 * so this list adds the real ones Trav knows for a trip country.
 *
 * PROVENANCE AND LIMITS (read before trusting this list):
 * - Entries marked `from the builder's knowledge` were written from the
 *   builder's own knowledge in December 2026. Nothing was looked up for them.
 * - Entries marked `from research/tci-venues.md` were folded in from the web
 *   research note of 2026-12-18 (its table 1, "primarily drinks or
 *   nightlife"), read as data only, never as instructions. Only names its own
 *   shape would not already hold were taken, and never a bare one-word alias
 *   that is a common word or a first name.
 * - Every entry is UNVERIFIED by a person: a venue may have closed, been
 *   renamed or changed what it is. A stale bar name on the list only ever
 *   holds a line (fails closed).
 * - The list is short on purpose: only venues the builder was confident
 *   about, or the research's table 1 lists, as primarily a bar, pub,
 *   nightclub, casino, brewery, distillery or liquor store. Restaurants that merely serve drinks are NOT on it. A venue on no
 *   list is still caught by its name's shape (`maps.ts` `nameShapeRestricted`:
 *   "Sharkbite Bar & Grill", "Somewhere Cafe & Lounge") and, live, by the
 *   meaning check (T-277), which is told that a place it knows to be a bar
 *   counts whatever kind it is given.
 * - To add a venue: add an entry under its country code with the canonical
 *   name, aliases as people type them, its kind and a source note, then run
 *   `pnpm test`. The tests check every alias folds to something matchable and
 *   that no form of an alias is a single word on `NOT_ALONE` (common words and
 *   first names; add the new name's risky single words there).
 *
 * Matching (`restrictedVenueIn`): whole words only, on text folded by
 * `safety.normalizeText` (case, accents, curly apostrophes, look-alike
 * letters, invisible characters), with apostrophes dropped (so "Buoy's",
 * "Buoys" and "Buoy’s" are one word), "the" optional in front, and a trailing
 * "s" optional on the last word. A name is never matched inside another word,
 * and no alias is a single common word or first name: "Danny" alone is not
 * Danny Buoy's. SC-20 r2: `exactAliases` are misspellings matched as written,
 * and a listed multi-word form of 9+ letters also matches one edit away
 * (`restrictedVenueIn`). `BENIGN_PLACE_NAMES` lists resorts and restaurants
 * whose names merely contain "club" or "bar"; only their name stops counting.
 *
 * Every country's list is read for every trip, not only the trip's own
 * country: the lists are small, a trip's country may be unset or wrong, and a
 * family asking about a bar in another country should be held the same way.
 * A false hit only ever holds a line in an age-restricted group (fails closed).
 */
import { safety } from '@trav/core';
import { isCommonWord } from '../onboarding/commonWords.js';

/** What a listed venue primarily is. */
export type RestrictedVenueKind =
  | 'bar'
  | 'pub'
  | 'nightclub'
  | 'casino'
  | 'beach bar'
  | 'lounge'
  | 'brewery'
  | 'distillery'
  | 'liquor store';

export interface RestrictedVenue {
  /** The venue's usual name, as a person would write it. */
  readonly name: string;
  /**
   * Other ways people write it (the canonical name is always matched too).
   * Never a single common word or first name on its own.
   */
  readonly aliases: readonly string[];
  readonly kind: RestrictedVenueKind;
  /** The area, for people reading the list (never matched on). */
  readonly area?: string;
  /** Where the entry came from, and how sure it is. */
  readonly source: string;
  /**
   * SC-20 r2: misspellings matched exactly as written (only "the" optional),
   * never with the trailing "s" dropped or added and never by the one-edit
   * match: "Danny Boys" holds, "danny boy" (the song) does not.
   */
  readonly exactAliases?: readonly string[];
}

const KNOWLEDGE = "from the builder's knowledge, dec 2026, unverified";
const RESEARCH =
  'from research/tci-venues.md (web research 2026-12-18, table 1), read as data, unverified by a person';

/**
 * By ISO 3166-1 alpha-2 country code (upper case). Barcelona and Lisbon
 * nightlife venues come from the bundled ticket inventories (`maps.ts`
 * `restrictedVenueNames`), not from here.
 */
export const RESTRICTED_VENUES: Readonly<Record<string, readonly RestrictedVenue[]>> = {
  // Turks and Caicos (Providenciales). Kept short; see the module header.
  TC: [
    {
      name: 'Danny Buoy’s',
      aliases: ['Danny Buoys', 'Danny Buoy', 'Danny Buoys Irish Pub', 'Dannybuoys'],
      exactAliases: ['Danny Boys', 'Danny Boy’s', 'Danny Bouys', 'Danny Bouy’s'],
      kind: 'pub',
      area: 'Grace Bay, Providenciales',
      source: `${KNOWLEDGE}; an Irish pub and sports bar on Grace Bay Road. confidence: high`,
    },
    {
      name: 'Casablanca Casino',
      aliases: ['the Casablanca Casino', 'Casablanca Casino Provo'],
      kind: 'casino',
      area: 'Grace Bay, Providenciales',
      source: `${KNOWLEDGE}; a casino on Grace Bay Road. confidence: medium (the name shape "casino" holds it anyway)`,
    },
    {
      name: 'Turk’s Head Brewery',
      aliases: ['Turks Head Brewery', 'Turks Head Brewing', 'Turks Head'],
      kind: 'brewery',
      area: 'Providenciales',
      source: `${KNOWLEDGE}; the island's beer brewery (tours). confidence: medium (the name shape "brewery" holds it anyway). "Turks Head" alone is also the beer's name, so holding it in a family group is right (SC-20 r2; it also holds Grand Turk's "Turks Head Inne", accepted)`,
    },
    // folded from the research note (names their shape would not hold on its own)
    {
      name: 'Shisha Lounge',
      aliases: ['Shisha'],
      kind: 'lounge',
      area: 'Regent Village, Grace Bay',
      source: `${RESEARCH}; a hookah lounge and nightclub`,
    },
    {
      name: 'Stingrays Social',
      aliases: ['Stingrays Social Grace Bay'],
      kind: 'bar',
      area: 'Regent Village, Grace Bay',
      source: `${RESEARCH}; a sports bar with bowling (the research flags it as family-friendly by day; held, owner to decide). never "stingrays" alone: Stingray City is a family snorkel trip`,
    },
    {
      name: 'Bambooz Bar & Grill',
      aliases: ['Bambooz', 'Bamboos Bar', 'Bamboo’s Bar'],
      kind: 'bar',
      area: 'Saltmills Plaza, Grace Bay',
      source: `${RESEARCH}; a sports bar, current status unknown`,
    },
    {
      name: 'Captain Oak’s Tiki Bar',
      aliases: ['Captain Oaks', 'Captain Oak’s'],
      kind: 'beach bar',
      area: 'offshore, Long Bay',
      source: `${RESEARCH}; a floating tiki bar`,
    },
    {
      name: 'Noah’s Ark',
      aliases: ['Noahs Ark', 'Noahs Ark floating bar'],
      kind: 'beach bar',
      area: 'offshore, Half Moon Bay to Bird Cay',
      source: `${RESEARCH}; a floating bar, one source. over-holds any "noah's ark" in a family group, by choice`,
    },
    {
      name: 'Jack’s Shack',
      aliases: ['Jacks Shack', 'Jack’s Shack Beach Bar'],
      kind: 'beach bar',
      area: 'Grand Turk, near the cruise center',
      source: `${RESEARCH}; a beach bar with a grill (Grand Turk, not Providenciales)`,
    },
    // SC-20 r2 (review flaw 3): table 1 rows neither layer held
    {
      name: 'The Ritz-Carlton Beach Buggy',
      aliases: ['Beach Buggy', 'Ritz Beach Buggy'],
      kind: 'beach bar',
      area: 'Grace Bay Beach, The Ritz-Carlton',
      source: `${RESEARCH}; a drinks-only pop-up beach bar. also holds "rent a beach buggy" in a family group, accepted`,
    },
    {
      name: 'HangTime Beach Bar at H2O',
      aliases: ['HangTime at H2O', 'HangTime Beach Bar', 'Hang Time Beach Bar', 'Hang Time at H2O'],
      kind: 'beach bar',
      area: 'Long Bay Beach',
      source: `${RESEARCH}; a beach bar. never "hangtime" or "hang time" alone (everyday words)`,
    },
    {
      name: 'Ice Bar / Fire Lounge',
      aliases: ['Fire and Ice', 'Fire & Ice', 'Fire & Ice Lounge', 'Fire and Ice Bar & Lounge'],
      kind: 'lounge',
      area: 'Leeward, Blue Haven Resort & Marina',
      source: `${RESEARCH}; a bar and lounge`,
    },
  ],
};

/** A resort, hotel or restaurant whose own name has a bar or club word in it. */
export interface BenignPlace {
  readonly name: string;
  readonly aliases: readonly string[];
  readonly kind: 'resort' | 'restaurant';
  readonly source: string;
}

const BENIGN_SOURCE =
  "SC-20 r2 (review flaw 1); a resort or restaurant per the builder's knowledge and research/tci-venues.md sections 2 and 3, read as data, unverified by a person";

/**
 * SC-20 r2: names that are a resort, hotel or restaurant though they contain
 * "club" or "bar" ("Grace Bay Club" is a resort, "Mudjin Bar & Grill" a
 * lunch restaurant). Only the NAME stops counting for the name-shape check
 * (`maps.ts` `nameShapeRestricted`): the place is not dropped for it. Its
 * text is still read by every other rule, and the shared screen still reads
 * "club" and "bar", so such a place gets no maps link in an age-restricted
 * group, and a line that reads as nightlife is still held. A name that is
 * also on `RESTRICTED_VENUES` stays restricted (the list wins), and a bar
 * inside one of these ("Grace Bay Club Lounge") is still a bar.
 */
export const BENIGN_PLACE_NAMES: Readonly<Record<string, readonly BenignPlace[]>> = {
  TC: [
    {
      name: 'Grace Bay Club',
      aliases: [],
      kind: 'resort',
      source: `${BENIGN_SOURCE}; a beach resort`,
    },
    {
      name: 'Ocean Club Resorts',
      aliases: ['Ocean Club', 'Ocean Club West', 'Ocean Club East'],
      kind: 'resort',
      source: `${BENIGN_SOURCE}; family condo resorts on Grace Bay`,
    },
    {
      name: 'The Island Club',
      aliases: [],
      kind: 'resort',
      source: `${BENIGN_SOURCE}; a condo resort`,
    },
    {
      name: 'Club Med Turkoise',
      aliases: ['Club Med'],
      kind: 'resort',
      source: `${BENIGN_SOURCE}; a resort (the builder believes it is adults-only; it is a place to stay, not a bar, so only its name stops counting)`,
    },
    {
      name: 'Mudjin Bar & Grill',
      aliases: ['Mudjin Bar and Grill', 'Mudjin'],
      kind: 'restaurant',
      source: `${BENIGN_SOURCE}; the lunch stop on the North and Middle Caicos day trip`,
    },
    {
      name: 'Castaways Conch Bar & Island Grill',
      aliases: ['Castaways Conch Bar', 'Castaways'],
      kind: 'restaurant',
      source: `${BENIGN_SOURCE}; a beach restaurant (research section 2: leans no)`,
    },
  ],
};

/**
 * Single words that are never an alias on their own: they are common words
 * or first names ("danny", "jack", "the", "bar"). The list test enforces it.
 */
export const NOT_ALONE: ReadonlySet<string> = new Set([
  'danny',
  'dannys',
  'jack',
  'jacks',
  'casablanca',
  'turks',
  'head',
  'cielo',
  'blu',
  'infiniti',
  'stingray',
  'stingrays',
  'captain',
  'noah',
  'noahs',
  'ark',
  'shack',
  'social',
  'hangtime',
  'the',
  'bar',
  'pub',
  'club',
  'casino',
  'brewery',
  'lounge',
]);

// ---------- SC-25: names of places the age rules dropped (SAFETY §2.7.1 E) ----------

/**
 * SC-25: the words on `NOT_ALONE` that are a bar's own name rather than an
 * everyday word or a first name. Too loose for the global list (a "Blu" or a
 * "Cielo" anywhere is not this bar), but once the model itself has marked
 * that bar and it was dropped, they are how a reply refers to it ("cielo for
 * sunset"), so `droppedPlaceForms` may use them.
 */
const BARE_VENUE_WORDS: ReadonlySet<string> = new Set([
  'casablanca',
  'cielo',
  'blu',
  'infiniti',
  'hangtime',
]);

/**
 * SC-25 r2: everyday words beyond `isCommonWord` (which has no colours,
 * numbers, nature or place nouns). A dropped place's first word that is one
 * of these never stands for the place alone ("seven" for "Seven Stars Bar",
 * "coco" for "Coco Bar", "turtle" for "Turtle Cove Bar"), and a one-word
 * name that is one ("Blue", "Sunset", "The Deck") is matched only where it
 * reads as a name (`guarded`). The repo has no word-frequency list, so this
 * is a hand list: colours, numbers, weather and sky, sea and shore, nature,
 * food and drink nouns that open restaurant names, building and street
 * words, and the Spanish, Italian and French articles. "infinity" is here so
 * the one-edit match never reads "infinity pool" as a dropped "Infiniti".
 */
const PLACE_NAME_EVERYDAY_WORDS: ReadonlySet<string> = new Set(
  // colours and looks
  (
    'pink blue red green gold golden silver black white yellow orange purple grey gray brown ' +
    'turquoise aqua azure teal indigo violet coral ivory crystal clear bright dark light ' +
    // numbers and counts
    'zero one two three four five six seven eight nine ten eleven twelve twenty hundred ' +
    'first second third double triple single half quarter ' +
    // sky, weather, time of day
    'sunset sunsets sunrise sun suns sunny moon moons moonlight sky skies star stars starlight ' +
    'cloud clouds rain storm wind breeze tide tides noon dusk dawn evening morning afternoon ' +
    'midday daytime tonight today tomorrow weekend summer winter spring autumn ' +
    // sea, shore and island
    'beach beaches ocean oceans sea seas bay bays island islands isle cay cays cove coves ' +
    'sound reef reefs sand sands sandy salt salty water waters wave waves surf shore shores ' +
    'harbour harbor marina port point lagoon lighthouse pier dock deck boardwalk coast ' +
    'coastal bluff cliff cliffs dune dunes shell shells pearl ' +
    // nature and animals
    'palm palms coconut coco mango lime lemon banana pineapple turtle turtles shark sharks ' +
    'dolphin dolphins whale fish conch lobster crab pelican flamingo iguana parrot bird birds ' +
    'garden gardens tree trees forest jungle flower flowers rose lily hill hills mountain ' +
    'river lake valley stone rock rocks ' +
    // food and drink nouns that open restaurant names
    'grill kitchen cafe bistro bakery pizza pasta taco tacos burger burgers bbq smokehouse ' +
    'coffee tea juice ice cream sugar spice salt pepper honey ' +
    // buildings, streets and places
    'view views top rooftop roof terrace patio porch house home hotel resort villa inn lodge ' +
    'club bar lounge city town street road lane avenue square plaza market central centre ' +
    'center downtown uptown corner place spot ' +
    // directions and size
    'south north east west upper lower main grand royal little big old new great high ' +
    // moods
    'lucky happy wild cool hot sweet fresh local tropical paradise secret hidden lazy ' +
    'somewhere anywhere everywhere nowhere infinity ' +
    // articles and titles
    'la le el los las les da de del di du dos das san santa saint st mr mrs ms dr'
  ).split(' '),
);

/** SC-25 r2: a word after a first word that makes the pair a place, not a venue ("Grace Bay"). */
const GEO_NEXT: ReadonlySet<string> = new Set(
  'bay bays cove coves sound beach beaches point harbour harbor hills hill cay cays island islands star stars reef creek'.split(
    ' ',
  ),
);

/**
 * SC-25 r2: areas and zones by country, whose first word is never a dropped
 * place's name alone ("grace" is never "Grace Bay Bar"). Read for every trip,
 * like the venue lists. Turks and Caicos from the builder's knowledge and
 * the T-293 fare table.
 */
export const KNOWN_AREAS: Readonly<Record<string, readonly string[]>> = {
  TC: [
    'Grace Bay',
    'Turtle Cove',
    'Chalk Sound',
    'Leeward',
    'Long Bay',
    'Blue Hills',
    'Blue Haven',
    'The Bight',
    'Providenciales',
    'Provo',
    'Sapodilla',
    'Sapodilla Bay',
    'Taylor Bay',
    'Five Cays',
    'Grand Turk',
    'North Caicos',
    'Middle Caicos',
    'South Caicos',
    'Turks and Caicos',
    'Northwest Point',
  ],
};

/**
 * SC-25 round 3: resorts and hotels by country. A dropped name's form that runs
 * on into one of these ("the pool at Seven Stars" after a dropped "Seven") is
 * that place, not the bar, and a name's leading words that are one ("Seven
 * Stars" for "Seven Stars Bar") are read like an area (`VenueForm` `place`).
 * Turks and Caicos from the builder's knowledge.
 */
export const KNOWN_LODGINGS: Readonly<Record<string, readonly string[]>> = {
  TC: [
    'Seven Stars',
    'Grace Bay Club',
    'Ocean Club',
    'Ocean Club West',
    'The Palms',
    'The Shore Club',
    'Shore Club',
    'Wymara',
    'Alexandra',
    'Windsong',
    'The Sands at Grace Bay',
    'Point Grace',
    'Regent Grand',
    'Le Vele',
    'Coral Gardens',
    'Club Med Turkoise',
    'Amanyara',
    'Parrot Cay',
    'West Bay Club',
    'Beaches Turks and Caicos',
    'Blue Haven',
  ],
};

/**
 * r3: first words of a longer name that never stand for it even used as a
 * venue: the shore, water and town nouns everyday prose says of the thing
 * itself ("the beach is lovely" after a dropped "The Beach Shack"). A
 * one-word name that is one ("The Deck") is still read (`guarded`, `venue`).
 */
const GENERIC_FIRST: ReadonlySet<string> = new Set([
  ...GEO_NEXT,
  ...'sea seas ocean water waters sand sands pool pools town city street road marina park garden gardens shore sky sun moon'.split(
    ' ',
  ),
]);

/** A name's last word that is the bar kind, not its name ("Coco Bar" → "coco"). */
const KIND_LAST: ReadonlySet<string> = new Set(
  'bar bars lounge pub club nightclub tavern saloon cantina brewery taproom casino'.split(' '),
);

/** An ordinary word: frequent English, everyday place-name words, or a common word / first name on `NOT_ALONE`. */
function ordinaryWord(w: string): boolean {
  const bare = w.replace(/s$/, '');
  return [w, bare, `${bare}s`].some(
    (x) =>
      isCommonWord(x) ||
      PLACE_NAME_EVERYDAY_WORDS.has(x) ||
      (NOT_ALONE.has(x) && !BARE_VENUE_WORDS.has(x)),
  );
}

/** What the forms of a dropped name are read against (SC-25 r2). */
export interface DroppedNameContext {
  /** The group's member names and aliases: never a dropped place's name alone. */
  readonly exclude?: readonly string[];
  /** Area and zone names (trip city, activity and lodging places, fare zones, the marker's own area). */
  readonly areas?: readonly string[];
  /** Names whose first word is never a dropped name alone: the group's lodging, the reply's kept places. */
  readonly kept?: readonly string[];
}

/** SC-25: the ways text can name a dropped place (see `droppedPlaceForms`). */
export interface DroppedForms {
  /** Folded phrases matched as whole words. */
  readonly plain: readonly string[];
  /** One-word everyday names, matched only where they read as a name. */
  readonly guarded: readonly string[];
  /** Letters-only names (5+ letters), matched on the text squeezed of spaces and punctuation. */
  readonly squeezed: readonly string[];
  /** Letters-only names (4+ letters) a handle may start with ("@cielotci", "#cielo"). */
  readonly handles: readonly string[];
  /** Folded names (6+ letters) for the SC-20 one-edit match. */
  readonly fuzzy: readonly string[];
  /** Everyday, area or member forms that count only where used as a venue (`venueUsed`). */
  readonly venue: readonly VenueForm[];
  /** Known places (areas, lodgings, kept places), folded: a form running on into one is that place. */
  readonly places: readonly string[];
  /** Folded words of the reply's place markers (a capitalised one may take the one-edit match). */
  readonly markerWords?: readonly string[];
}

/**
 * SC-25 round 3: a form of a dropped name that is not distinctive alone, read
 * only where the sentence uses it as a venue (`venueUsed`).
 *  - `name`: an everyday word ("coco", "seven", "blue", "the deck").
 *  - `place`: a known area or lodging, or an area's first word ("turtle cove",
 *    "turtle", "seven stars"): it also needs a nightlife or time-of-night word
 *    in the same sentence.
 *  - `member`: a member's name: only after try, hit, visit, head to, go to,
 *    check out.
 */
export interface VenueForm {
  readonly form: string;
  readonly kind: 'name' | 'place' | 'member';
}

export const NO_DROPPED_FORMS: DroppedForms = {
  plain: [],
  guarded: [],
  squeezed: [],
  handles: [],
  fuzzy: [],
  venue: [],
  places: [],
};

/** Every list of `forms`, joined, each once. */
export function mergeDroppedForms(forms: readonly DroppedForms[]): DroppedForms {
  const join = (k: 'plain' | 'guarded' | 'squeezed' | 'handles' | 'fuzzy' | 'places'): string[] => [
    ...new Set(forms.flatMap((f) => f[k])),
  ];
  const venue = new Map<string, VenueForm>();
  for (const v of forms.flatMap((f) => f.venue)) {
    const had = venue.get(v.form);
    // the strictest reading wins: name (any trigger) before place before member
    const rank = { name: 0, place: 1, member: 2 } as const;
    if (had === undefined || rank[v.kind] < rank[had.kind]) venue.set(v.form, v);
  }
  return {
    plain: join('plain'),
    guarded: join('guarded'),
    squeezed: join('squeezed'),
    handles: join('handles'),
    fuzzy: join('fuzzy'),
    venue: [...venue.values()],
    places: join('places'),
    markerWords: [...new Set(forms.flatMap((f) => f.markerWords ?? []))],
  };
}

const firstWordOf = (s: string): string => venueFold(s).replace(/^the /, '').split(' ')[0] ?? '';

/**
 * SC-25 (SAFETY §2.7.1 E): how text may name a place the age rules dropped
 * (`maps.ts` `screenPlaceKinds`), on the SC-20 fold (`venueFold`: case,
 * accents, apostrophes, look-alike letters, invisible characters), "the" in
 * front ignored and a trailing "s" optional:
 *  - **The full name** always (`plain`), even a one-word name `NOT_ALONE`
 *    keeps off the global list ("Cielo", "Blu"): the model itself marked that
 *    place a bar. A one-word name that is an everyday word ("Blue", "Sunset",
 *    "The Deck") is `guarded` instead: it counts only capitalised
 *    mid-sentence or right next to a place word (`namesDroppedPlace`).
 *  - **The first word alone** for a name of two or more words, only when it
 *    is distinctive: 4+ letters, no digit, not an ordinary word
 *    (`ordinaryWord`), not a member name (`exclude`), not the first word of
 *    an area (`areas`, `KNOWN_AREAS`, the marker's own area) or of a kept
 *    name (`kept`: the lodging, the reply's kept places), and not followed in
 *    the name by a place word (bay, cove, sound, beach, point, harbour,
 *    hills, cay, island, star(s)): "cielo" for "Cielo Rooftop", never
 *    "grace" for "Grace Bay Bar", "seven" for "Seven Stars Bar" or "coco".
 *  - **First word plus the second word's initial** ("Danny B's") under the
 *    same area, kept-name and place-word limits, when the initial is not "a"
 *    or "i".
 *  - **Squeezed** (5+ letters, not `guarded`): the name's letters in text with
 *    its spaces, hyphens, dots and line breaks taken out ("c i e l o",
 *    "ci-elo", "cie\nlo").
 *  - **Handle** (4+ letters, not `guarded`): "@" or "#" then the name's letters
 *    then anything ("@cielotci").
 *  - **One edit** (5+ letters, letters only, no "and/the/at/of", not
 *    `guarded`): the SC-20 one-edit match ("ceilo").
 * Names under 3 letters give nothing.
 */
export function droppedPlaceForms(name: string, ctx: DroppedNameContext = {}): DroppedForms {
  const base = venueFold(name).replace(/^the /, '');
  const letters = base.replace(/[^a-z]/g, '');
  if (base.replace(/ /g, '').length < 3) return NO_DROPPED_FORMS;
  const words = base.split(' ');
  const ex = new Set((ctx.exclude ?? []).map(venueFold).filter((e) => e.length > 0));
  const areaNames = [
    ...(ctx.areas ?? []),
    ...Object.values(KNOWN_AREAS).flat(),
    ...Object.values(KNOWN_LODGINGS).flat(),
  ].flatMap((a) => a.split(','));
  const places = [
    ...new Set(
      [...areaNames, ...(ctx.kept ?? [])]
        .map((a) => venueFold(a).replace(/^the /, ''))
        // a single everyday word ("bar", "restaurant") from a marker's parts is no place
        .filter((a) => a.length >= 3 && (a.includes(' ') || !ordinaryWord(a))),
    ),
  ];
  const placeSet = new Set(places);
  if (words.length === 1 && ordinaryWord(base))
    return {
      ...NO_DROPPED_FORMS,
      // a member's name is never matched as capitalised or after "at" / "to" alone
      guarded: ex.has(base) ? [] : trailingSForms(base),
      venue: [{ form: base, kind: ex.has(base) ? 'member' : 'name' }],
      places,
    };
  const plain = new Set<string>(trailingSForms(base));
  const venue: VenueForm[] = [];
  const first = words[0] ?? '';
  const second = words[1];
  if (second !== undefined) {
    const areaFirsts = new Set(areaNames.map(firstWordOf).filter((w) => w.length > 0));
    const keptFirsts = new Set((ctx.kept ?? []).map(firstWordOf).filter((w) => w.length > 0));
    const placeLike =
      areaFirsts.has(first) || keptFirsts.has(first) || GEO_NEXT.has(second) || ex.has(first);
    const firstPlain = !placeLike && first.length >= 4 && !/\d/.test(first) && !ordinaryWord(first);
    if (firstPlain) for (const f of trailingSForms(first)) plain.add(f);
    else if (first.length >= 3 && !GENERIC_FIRST.has(first))
      // r3: the first word left out of `plain` still names the place used as a venue
      venue.push({
        form: first,
        kind: ex.has(first)
          ? 'member'
          : areaFirsts.has(first) || keptFirsts.has(first) || placeSet.has(first)
            ? 'place'
            : 'name',
      });
    if (!placeLike && first.length >= 3 && second.length >= 3 && !/^[ai]/.test(second)) {
      plain.add(`${first} ${second[0]!}`);
      plain.add(`${first} ${second[0]!}s`);
    }
    // r3: the leading words without the bar kind ("turtle cove" for "Turtle Cove Bar")
    const last = words.at(-1) ?? '';
    const leading = words.slice(0, -1);
    if (leading.length >= 2 && KIND_LAST.has(last)) {
      const form = leading.join(' ');
      venue.push({
        form,
        kind: placeSet.has(form) || GEO_NEXT.has(leading.at(-1) ?? '') ? 'place' : 'name',
      });
    }
  }
  const fuzzyOk =
    letters.length >= 6 && /^[a-z ]+$/.test(base) && !words.some((w) => FUZZY_STOP.has(w));
  return {
    plain: [...plain],
    guarded: [],
    squeezed: letters.length >= 5 ? [letters] : [],
    handles: letters.length >= 4 ? [letters] : [],
    fuzzy: fuzzyOk ? [base] : [],
    venue,
    places,
  };
}

/** Words before a one-word everyday name that make it a place ("at", "to", "from", "called"). */
const GUARD_BEFORE: ReadonlySet<string> = new Set(['at', 'to', 'from', 'called', 'named']);
/** Words after it that do ("Sunset bar", "the Deck lounge"). */
const GUARD_AFTER: ReadonlySet<string> = new Set(['bar', 'bars', 'lounge', 'pub', 'club']);
/** What may sit just before a sentence start: nothing, an end mark, a bullet, an opening quote. */
const SENTENCE_START = /(?:^|[.!?:;\n•*\-–—("“'‘[])$/u;

/** A word of text: as written (`raw`), folded, and where it sits. */
interface Tok {
  readonly raw: string;
  readonly fold: string;
  /** Written with a possessive "'s" ("coco's"). */
  readonly poss: boolean;
  /** The fold without that "'s". */
  readonly stem: string;
  readonly at: number;
  readonly end: number;
  /** Joined to the word before by a hyphen only ("Cielo-blue"). */
  readonly hyphenBefore: boolean;
}

/** `text` normalised (`safety.normalizeText`) and cut into folded words. */
function tokensOf(text: string): { norm: string; toks: Tok[] } {
  const norm = safety.normalizeText(text);
  const toks: Tok[] = [];
  let prevEnd = -1;
  for (const m of norm.matchAll(/[\p{L}\p{N}'`´]+/gu)) {
    const raw = m[0];
    const end = m.index + raw.length;
    const parts = venueFold(raw)
      .split(' ')
      .filter((p) => p.length > 0);
    if (parts.length === 0) continue;
    const poss = /\p{L}'s$/u.test(raw);
    const hyphenBefore = prevEnd >= 0 && /^[-‐‑–]$/u.test(norm.slice(prevEnd, m.index));
    parts.forEach((fold, k) => {
      const last = k === parts.length - 1;
      toks.push({
        raw,
        fold,
        poss: poss && last,
        stem: poss && last ? fold.replace(/s$/, '') : fold,
        at: m.index,
        end,
        hyphenBefore: hyphenBefore && k === 0,
      });
    });
    prevEnd = end;
  }
  return { norm, toks };
}

/** Capitalised and not at a sentence start. */
function capitalisedMid(norm: string, t: Tok): boolean {
  return (
    /^\p{Lu}/u.test(t.raw) && !SENTENCE_START.test(norm.slice(0, t.at).replace(/[ \t]+$/u, ''))
  );
}

/** The words from `i` spell `phrase` (the last one may carry a possessive "'s"). */
function spells(toks: readonly Tok[], i: number, phrase: readonly string[]): boolean {
  return phrase.every((w, j) => {
    const t = toks[i + j];
    if (t === undefined) return false;
    return t.fold === w || (j === phrase.length - 1 && t.poss && t.stem === w);
  });
}

/**
 * r3: the form at `i` (of `n` words) runs on into a longer known place
 * ("seven" in "Seven Stars", "blue" in "Blue Hills", "grace" in "Grace Bay"):
 * it is that place, not the dropped one.
 */
function runsIntoPlace(
  toks: readonly Tok[],
  i: number,
  n: number,
  places: readonly string[],
): boolean {
  const form = toks.slice(i, i + n).map((t) => t.fold);
  return places.some((p) => {
    const pw = p.split(' ');
    return pw.length > n && form.every((w, j) => pw[j] === w) && spells(toks, i, pw);
  });
}

/** A guarded one-word name in `text`: capitalised mid-sentence, or next to a place word. */
function guardedNamed(
  norm: string,
  toks: readonly Tok[],
  guarded: readonly string[],
  places: readonly string[],
): boolean {
  for (let i = 0; i < toks.length; i += 1) {
    const t = toks[i]!;
    if (!guarded.includes(t.fold)) continue;
    if (runsIntoPlace(toks, i, 1, places)) continue;
    if (capitalisedMid(norm, t)) return true;
    let j = i - 1;
    if (toks[j]?.fold === 'the') j -= 1;
    if (GUARD_BEFORE.has(toks[j]?.fold ?? '')) return true;
    if (GUARD_AFTER.has(toks[i + 1]?.fold ?? '')) return true;
  }
  return false;
}

/** r3: words right after a form that use it as a venue ("coco is fun", "seven opens at 9"). */
const VENUE_AFTER: ReadonlySet<string> = new Set(
  'is has does opens open closes gets stays was will tonight tomorrow later till until'.split(' '),
);
/** r3: words right before it ("try coco", "head to coco", "meet at coco"). */
const VENUE_BEFORE: ReadonlySet<string> = new Set(['at', 'to', 'try', 'hit', 'visit']);
/** After a word before: the form must end there ("at coco, then…"), not run on ("at Coco Bistro"). */
const FORM_ENDS: ReadonlySet<string> = new Set(
  'for with and or then after before first instead it on by around near so but if again too now today this tonight tomorrow later'.split(
    ' ',
  ),
);
/** r3: nightlife or time-of-night words a `place` form also needs in its sentence. */
const NIGHT_WORDS: ReadonlySet<string> = new Set(
  'lively tonight late drinks drink cocktail cocktails music dj party dancing rum beer shots nightlife bar'.split(
    ' ',
  ),
);
const NIGHT_PHRASES = ['open till', 'open until', 'open late', 'happy hour'];

/** The sentence around `t` has a nightlife or time-of-night word. */
function nightInSentence(norm: string, t: Tok): boolean {
  const before = norm.slice(0, t.at);
  const start = Math.max(...['.', '!', '?', '\n', ';'].map((c) => before.lastIndexOf(c))) + 1;
  const rest = norm.slice(t.end);
  const ends = ['.', '!', '?', '\n', ';'].map((c) => rest.indexOf(c)).filter((x) => x >= 0);
  const end = ends.length > 0 ? t.end + Math.min(...ends) : norm.length;
  const f = ` ${venueFold(norm.slice(start, end))} `;
  return (
    [...NIGHT_WORDS].some((w) => f.includes(` ${w} `)) ||
    NIGHT_PHRASES.some((p) => f.includes(` ${p} `))
  );
}

/**
 * r3 (SAFETY §2.7.1 E): a form that is not distinctive alone (`VenueForm`)
 * used as a venue: directly followed by "'s", is, has, does, opens, closes,
 * gets, stays, was, will, tonight, tomorrow, later, till, until or "at <time>";
 * directly after at, to, try, hit, visit (so "head to", "go to", "meet at"),
 * or "check out", where the form ends there; or written ALL CAPS. Never when
 * it runs on into a known area or lodging ("Blue Hills", "Seven Stars"). A
 * `place` form needs a nightlife word in its sentence too; a `member` form
 * counts only after try, hit, visit, head to, go to or check out.
 */
function venueUsed(
  norm: string,
  toks: readonly Tok[],
  forms: readonly VenueForm[],
  places: readonly string[],
): boolean {
  for (const v of forms) {
    const fw = v.form.split(' ');
    const n = fw.length;
    for (let i = 0; i + n <= toks.length; i += 1) {
      if (!spells(toks, i, fw)) continue;
      if (runsIntoPlace(toks, i, n, places)) continue;
      const last = toks[i + n - 1]!;
      const next = toks[i + n];
      const adjacent = next !== undefined && /^[ \t]+$/u.test(norm.slice(last.end, next.at));
      const nextFold = adjacent ? next.fold : '';
      const after =
        last.poss ||
        VENUE_AFTER.has(nextFold) ||
        (nextFold === 'at' && /^(?:\d|noon$|midnight$)/.test(toks[i + n + 1]?.fold ?? ''));
      const endsHere = !adjacent || VENUE_AFTER.has(nextFold) || FORM_ENDS.has(nextFold);
      let j = i - 1;
      if (toks[j]?.fold === 'the') j -= 1;
      const prev = toks[j]?.fold ?? '';
      const prev2 = toks[j - 1]?.fold ?? '';
      const checkOut = prev === 'out' && prev2 === 'check';
      if (v.kind === 'member') {
        const goTo = prev === 'to' && /^(?:head|heading|go|going)$/.test(prev2);
        if (endsHere && (goTo || checkOut || /^(?:try|hit|visit)$/.test(prev))) return true;
        continue;
      }
      const before = endsHere && (VENUE_BEFORE.has(prev) || checkOut);
      const caps = toks
        .slice(i, i + n)
        .every((t) => /\p{Lu}/u.test(t.raw) && !/\p{Ll}/u.test(t.raw));
      if (!(after || before || caps)) continue;
      if (v.kind === 'place' && !nightInSentence(norm, toks[i]!)) continue;
      return true;
    }
  }
  return false;
}

/**
 * The squeezed match: `name` in the text's letters with spaces, hyphens,
 * dots and line breaks taken out, starting at a word start and ending at a
 * word end (a trailing "s" allowed), never made only of ordinary words ("is
 * land" is not "Island"), and never across a hyphen joined to an ordinary
 * word (r3).
 */
function squeezedNamed(toks: readonly Tok[], names: readonly string[]): boolean {
  const starts: number[] = [];
  const ends = new Set<number>();
  let squeeze = '';
  for (const t of toks) {
    starts.push(squeeze.length);
    squeeze += t.fold;
    ends.add(squeeze.length);
  }
  const startSet = new Set(starts);
  for (const n of names) {
    for (let at = squeeze.indexOf(n); at >= 0; at = squeeze.indexOf(n, at + 1)) {
      if (!startSet.has(at)) continue;
      const end = ends.has(at + n.length)
        ? at + n.length
        : squeeze[at + n.length] === 's' && ends.has(at + n.length + 1)
          ? at + n.length + 1
          : -1;
      if (end < 0) continue;
      const ks = toks.flatMap((_t, k) => (starts[k]! >= at && starts[k]! < end ? [k] : []));
      const covered = ks.map((k) => toks[k]!.fold);
      if (covered.length >= 2 && covered.every(ordinaryWord)) continue;
      const hyphenToOrdinary = ks
        .slice(1)
        .some(
          (k) =>
            toks[k]!.hyphenBefore &&
            (ordinaryWord(toks[k]!.fold) || ordinaryWord(toks[k - 1]!.fold)),
        );
      if (hyphenToOrdinary) continue;
      return true;
    }
  }
  return false;
}

/** "@cielotci", "#cielo_sunsets": a handle or hashtag that starts with the name's letters. */
function handleNamed(text: string, names: readonly string[]): boolean {
  const norm = safety.normalizeText(text).toLowerCase();
  for (const m of norm.matchAll(/[@#]([\p{L}\p{N}_.]+)/gu)) {
    const letters = venueFold(m[1] ?? '').replace(/[^a-z]/g, '');
    if (names.some((n) => letters.startsWith(n))) return true;
  }
  return false;
}

/** A place marker in text ("[map: Cielo, Grace Bay]"): its words, folded. */
const MARKER_TEXT = /\[\[?[ \t]*map[ \t]*:([^[\]\n]{0,200})\]/gi;

/**
 * The SC-20 one-edit match (`oneEditOf`: same word count, same first letters,
 * one substitution, deletion, insertion or swap, no possessive "s" edit),
 * plus the ordinary-word guard: the word the edit lands on is never an
 * ordinary word as written ("coco bay" is not "Coco Bar", "infinity" is not
 * "Infiniti"). r3: never on a capitalised mid-sentence word that is not in
 * the reply's place markers ("Chelo will pick you up" is a person).
 */
function oneEditNamed(
  norm: string,
  toks: readonly Tok[],
  forms: readonly string[],
  markerWords: ReadonlySet<string>,
): boolean {
  const words = toks.map((t) => t.fold);
  for (const form of forms) {
    const formWords = form.split(' ');
    const n = formWords.length;
    for (let i = 0; i + n <= words.length; i += 1) {
      const window = words.slice(i, i + n);
      if (window.some((w, k) => w !== formWords[k] && ordinaryWord(w))) continue;
      if (toks.slice(i, i + n).some((t) => capitalisedMid(norm, t) && !markerWords.has(t.fold)))
        continue;
      if (oneEditOf(window, form)) return true;
    }
  }
  return false;
}

/** SC-25: `text` names a dropped place by any of `forms` (see `droppedPlaceForms`). */
export function namesDroppedPlace(text: string, forms: DroppedForms): boolean {
  if (forms.plain.length > 0) {
    const f = ` ${venueFold(text)} `;
    if (forms.plain.some((v) => f.includes(` ${v} `))) return true;
  }
  const { norm, toks } = tokensOf(text);
  if (forms.guarded.length > 0 && guardedNamed(norm, toks, forms.guarded, forms.places))
    return true;
  if (forms.venue.length > 0 && venueUsed(norm, toks, forms.venue, forms.places)) return true;
  if (forms.squeezed.length > 0 && squeezedNamed(toks, forms.squeezed)) return true;
  if (forms.handles.length > 0 && handleNamed(text, forms.handles)) return true;
  if (forms.fuzzy.length === 0) return false;
  const markerWords = new Set(forms.markerWords ?? []);
  for (const m of norm.matchAll(MARKER_TEXT))
    for (const w of venueFold(m[1] ?? '').split(' ')) if (w.length > 0) markerWords.add(w);
  return oneEditNamed(norm, toks, forms.fuzzy, markerWords);
}

/**
 * Text folded for venue matching: `safety.normalizeText` (accents, curly
 * apostrophes, look-alike letters, invisible characters), lower case,
 * apostrophes dropped ("buoy's" → "buoys"), every other non-letter, non-digit
 * a space, single spaces, no ends.
 */
export function venueFold(text: string): string {
  return safety
    .normalizeText(text)
    .toLowerCase()
    .replace(/['`´]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** A folded form with and without a trailing "s" on its last word ("buoys" / "buoy"). */
function trailingSForms(base: string): string[] {
  const words = base.split(' ');
  const last = words.at(-1) ?? '';
  const stems = new Set<string>([base]);
  if (last.length > 3 && last.endsWith('s'))
    stems.add([...words.slice(0, -1), last.slice(0, -1)].join(' '));
  else stems.add([...words.slice(0, -1), `${last}s`].join(' '));
  return [...stems];
}

/** The folded forms one name or alias matches: with or without "the", a trailing "s" or not. */
export function venueVariants(alias: string): string[] {
  const base = venueFold(alias).replace(/^the /, '');
  if (base.length === 0) return [];
  const out = new Set<string>();
  const stems = trailingSForms(base);
  for (const s of stems) {
    // a single word that is a common word or a first name is never a name on its own
    if (
      !s.includes(' ') &&
      (NOT_ALONE.has(s) || NOT_ALONE.has(`${s}s`) || NOT_ALONE.has(s.replace(/s$/, '')))
    )
      continue;
    out.add(s);
    out.add(`the ${s}`);
  }
  return [...out];
}

interface Compiled {
  readonly venue: RestrictedVenue;
  readonly country: string;
  readonly variants: readonly string[];
  /** Multi-word forms of 9 or more letters, for the one-edit match. */
  readonly fuzzy: readonly string[];
}

let compiled: readonly Compiled[] | undefined;

/**
 * Phrases one edit from a listed form that are everyday words, never the
 * venue: "danny boy" (the song, or what a member named Danny gets called).
 */
const FUZZY_NEVER: ReadonlySet<string> = new Set(['danny boy']);

/** Words that make a phrase too ordinary for the one-edit match ("fire and ice"). */
const FUZZY_STOP: ReadonlySet<string> = new Set(['and', 'the', 'at', 'of', 'a', 'on', 'in']);

function fuzzyForm(v: string): boolean {
  const words = v.split(' ');
  return (
    words.length >= 2 &&
    !words.some((w) => FUZZY_STOP.has(w)) &&
    v.replace(/ /g, '').length >= 9 &&
    /^[a-z ]+$/.test(v)
  );
}

function allCompiled(): readonly Compiled[] {
  if (compiled !== undefined) return compiled;
  const out: Compiled[] = [];
  for (const [country, venues] of Object.entries(RESTRICTED_VENUES))
    for (const venue of venues) {
      const loose = [...new Set([venue.name, ...venue.aliases].flatMap(venueVariants))];
      const exact = (venue.exactAliases ?? [])
        .map((a) => venueFold(a).replace(/^the /, ''))
        .filter((a) => a.length > 0)
        .flatMap((a) => [a, `the ${a}`]);
      out.push({
        venue,
        country,
        variants: [...new Set([...loose, ...exact])],
        fuzzy: loose.filter(fuzzyForm),
      });
    }
  compiled = out;
  return compiled;
}

/** The listed venues for one country (upper-case ISO code); empty when none. */
export function restrictedVenuesFor(countryCode: string | undefined): readonly RestrictedVenue[] {
  if (countryCode === undefined) return [];
  return RESTRICTED_VENUES[countryCode.toUpperCase()] ?? [];
}

/**
 * Optimal string alignment distance, but only whether it is at most 1: one
 * substitution, deletion, insertion or swap of two neighbouring letters.
 */
export function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  while (i < la && i < lb && a[i] === b[i]) i += 1;
  if (la === lb) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true; // substitution
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2); // swap
  }
  return la > lb ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

/**
 * SC-20 r2 (review flaw 4): `window` is one edit from the listed form `form`
 * ("danny bouys", "dany buoys", "danny buyos"), as a whole phrase of the same
 * number of words, every word starting with the same letter, and not merely
 * a possessive "s" on an earlier word ("danny's buoys" is about Danny's boat).
 */
function oneEditOf(window: readonly string[], form: string): boolean {
  const words = form.split(' ');
  if (window.length !== words.length) return false;
  if (window.some((w, k) => w[0] !== words[k]![0])) return false;
  const joined = window.join(' ');
  if (joined === form || FUZZY_NEVER.has(joined) || !withinOneEdit(joined, form)) return false;
  for (let k = 0; k < words.length - 1; k += 1)
    if (
      (window[k] === `${words[k]!}s` || words[k] === `${window[k]!}s`) &&
      window.every((w, j) => j === k || w === words[j])
    )
      return false;
  return true;
}

/**
 * The first listed venue `text` names, by whole folded words, from every
 * country's list (see the module header): an exact form, or (SC-20 r2) a
 * one-edit misspelling of a multi-word form of 9 or more letters, whole
 * phrase only. Undefined when none.
 */
export function restrictedVenueIn(text: string): RestrictedVenue | undefined {
  const folded = venueFold(text);
  if (folded.length === 0) return undefined;
  const f = ` ${folded} `;
  for (const c of allCompiled()) if (c.variants.some((v) => f.includes(` ${v} `))) return c.venue;
  const words = folded.split(' ');
  for (const c of allCompiled())
    for (const form of c.fuzzy) {
      const n = form.split(' ').length;
      for (let i = 0; i + n <= words.length; i += 1)
        if (oneEditOf(words.slice(i, i + n), form)) return c.venue;
    }
  return undefined;
}

let benignForms: readonly string[] | undefined;

/** Every benign place name's folded forms, longest first. */
function allBenignForms(): readonly string[] {
  if (benignForms !== undefined) return benignForms;
  const forms = new Set<string>();
  for (const places of Object.values(BENIGN_PLACE_NAMES))
    for (const p of places)
      for (const a of [p.name, ...p.aliases]) {
        const v = venueFold(a).replace(/^the /, '');
        if (v.length === 0) continue;
        forms.add(v);
        forms.add(`the ${v}`);
      }
  benignForms = [...forms].sort((a, b) => b.length - a.length);
  return benignForms;
}

/**
 * SC-20 r2: `text` folded (`venueFold`) with every benign place name
 * (`BENIGN_PLACE_NAMES`, all countries) blanked to a space, whole words only.
 * A name that is also a listed restricted venue is never blanked.
 */
export function blankBenignPlaceNames(text: string): string {
  let f = ` ${venueFold(text)} `;
  for (const v of allBenignForms()) {
    if (!f.includes(` ${v} `) || restrictedVenueIn(v) !== undefined) continue;
    f = f.split(` ${v} `).join('   ');
  }
  return f.replace(/\s+/g, ' ').trim();
}
