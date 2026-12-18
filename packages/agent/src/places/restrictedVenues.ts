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

/** The folded forms one name or alias matches: with or without "the", a trailing "s" or not. */
export function venueVariants(alias: string): string[] {
  const base = venueFold(alias).replace(/^the /, '');
  if (base.length === 0) return [];
  const out = new Set<string>();
  const words = base.split(' ');
  const last = words.at(-1) ?? '';
  const stems = new Set<string>([base]);
  if (last.length > 3 && last.endsWith('s'))
    stems.add([...words.slice(0, -1), last.slice(0, -1)].join(' '));
  else stems.add([...words.slice(0, -1), `${last}s`].join(' '));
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
