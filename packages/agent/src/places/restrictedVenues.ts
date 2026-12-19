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
import { nightClockIn } from './nightHours.js';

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
      // T-310: the one-word spelling is the bar's own ("try HangTime on Long Bay tonight");
      // matched exactly as written, never "hang time" (two words, an everyday phrase)
      exactAliases: ['HangTime'],
      kind: 'beach bar',
      area: 'Long Bay Beach',
      source: `${RESEARCH}; a beach bar. "hangtime" (one word) exactly as written, never "hang time" alone (an everyday phrase)`,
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
    // T-310 / SC-27: Club Med Turkoise is NOT here (an adults-only resort): see
    // `ADULTS_ONLY_STAYS`. "club med" in a family group's ask is read like any club.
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

/** A place to stay that is adults-only (SC-27). */
export interface AdultsOnlyStay {
  readonly name: string;
  readonly aliases: readonly string[];
  readonly source: string;
}

/**
 * T-310 / SC-27 (SAFETY §2.7.1 E): resorts that take adults only. In an
 * age-restricted group such a place never gets a link, whatever its kind (the
 * `STAY_DENY` rule in `maps.ts` reads this list beside its words), and it is
 * never the group's own benign stay name (`ownStayNames`). Its name is not on
 * `BENIGN_PLACE_NAMES`, so a name with "club" in it ("Club Med Turkoise") is
 * also read by the name shape and dropped whole in a family group.
 */
export const ADULTS_ONLY_STAYS: Readonly<Record<string, readonly AdultsOnlyStay[]>> = {
  TC: [
    {
      name: 'Club Med Turkoise',
      aliases: ['Turkoise'],
      source:
        "from the builder's knowledge, dec 2026, unverified by a person; an adults-only resort on Grace Bay (SC-27: its old benign-list note said so)",
    },
  ],
  JM: [
    {
      name: 'Hedonism II',
      aliases: ['Hedonism', 'Hedonism II Resort'],
      source:
        "T-320 r2 #1 (review); from the builder's knowledge, dec 2026, unverified by a person; an adults-only resort in Negril",
    },
  ],
};

let adultsOnlyForms: readonly string[] | undefined;

/** `text` names an adults-only stay (`ADULTS_ONLY_STAYS`, every country), whole folded words. */
export function namesAdultsOnlyStay(text: string): boolean {
  adultsOnlyForms ??= Object.values(ADULTS_ONLY_STAYS)
    .flat()
    .flatMap((s) => [s.name, ...s.aliases])
    .map((a) => venueFold(a).replace(/^the /, ''))
    .filter((a) => a.length > 0);
  const f = ` ${venueFold(text)} `;
  return adultsOnlyForms.some((a) => f.includes(` ${a} `));
}

// ---------- T-320: benign place names in an ask, a reply and the screen ----------

/** Club words a stay's own name may carry ("Sunset Beach Club", "Palm Club Resort"). */
const STAY_CLUB_WORDS: ReadonlySet<string> = new Set(['club', 'clubs']);
/** Words that say "a place to stay", never the stay's own name on their own. */
const STAY_NAME_WORDS: ReadonlySet<string> = new Set(
  'resort resorts hotel hotels suites villa villas inn lodge residences condos condo apartments beach the at and of'.split(
    ' ',
  ),
);

/**
 * T-320 r1 #2: words that make a restricted phrase with "club" right beside
 * it ("strip club", "club 18", "midnight club", "players club"): a stay name
 * with one of these next to its "club" is never benign.
 */
const CLUB_RESTRICTED_NEIGHBOURS: ReadonlySet<string> = new Set(
  'strip stripper night nite gentlemen gentlemens gentleman gents cigar cigars smokers smoker smoking kush cannabis weed late midnight players player 18 21 adult adults swingers swinger hookah shisha cocktail cocktails wine beer beers rum party dance after vip'.split(
    ' ',
  ),
);

/**
 * T-312 (review T-320 r3 #1): adult words the core tagger does not read on
 * their own. A stay name that has one, once its club words are out, is never
 * benign ("Club Sex Resort", "Vape Club Inn", "420 Club Resort"). A plural
 * "s" is read too ("vapes").
 */
const STAY_ADULT_WORDS: ReadonlySet<string> = new Set(
  // T-314 item 5: karaoke, tantra, libertine, ibiza; "after hours" is read as a phrase in
  // `ownStayNames`
  'sex ecstasy molly cocaine 420 vape spirits burlesque nudist lust xxx erotic fetish cannabis weed hash karaoke tantra libertine ibiza'.split(
    ' ',
  ),
);

/** Words that may follow a stay's "club" ("X Club Resort", "X Club & Spa", "Ocean Club West"). */
const CLUB_TAIL_WORDS: ReadonlySet<string> = new Set(
  'resort resorts hotel hotels suites villa villas inn lodge residences condos condo apartments spa & and west east north south'.split(
    ' ',
  ),
);

/** r2 #1: words that say a name is a place to stay (one is needed for an own stay to count). */
const STAY_REQUIRED_WORDS: ReadonlySet<string> = new Set(
  'resort resorts hotel hotels inn inns villa villas suites lodge house apartments residences condos'.split(
    ' ',
  ),
);
/** r2 #1: the words before a last-word "club" that make it a stay's name ("Sunset Beach Club"). */
const CLUB_STAY_BEFORE: ReadonlySet<string> = new Set(
  'beach bay yacht golf country ocean island'.split(' '),
);

/** r2 #1: the folded name has a stay word, or ends in "club" after beach, bay, yacht, golf, country, ocean or island. */
function hasStayWord(words: readonly string[]): boolean {
  if (words.some((w) => STAY_REQUIRED_WORDS.has(w))) return true;
  const last = words.at(-1) ?? '';
  return STAY_CLUB_WORDS.has(last) && CLUB_STAY_BEFORE.has(words.at(-2) ?? '');
}

/** A name folded for an EXCUSING phrase match: like `venueFold`, but "&" kept as a word. */
export function phraseFold(text: string): string {
  return safety
    .normalizeText(text)
    .toLowerCase()
    .replace(/['`´]/g, '')
    .replace(/&/g, ' & ')
    .replace(/[^a-z0-9&]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();
}

/**
 * T-320 (SAFETY §2.7.1 E): which of the group's own lodging names (the trip's
 * stays, lodging bookings and activities marked as lodging, as the loop
 * gathers them) count as a benign place name. When unsure, a name is not
 * benign. A name counts when, folded and without a leading "the":
 *  - it has two or more words and at most 60 characters;
 *  - it is not a listed restricted venue (`restrictedVenueIn`) and not an
 *    adults-only stay (`namesAdultsOnlyStay`);
 *  - r1 #2: every "club" in it is forgiven: the last word, or followed only by
 *    stay words ("X Beach Club", "X Club Resort", "X Club & Spa", "Ocean Club
 *    West"), or the first word when the rest has a stay word ("Club Paradise
 *    Resort"); and never next to a word that makes a restricted phrase with
 *    it (`CLUB_RESTRICTED_NEIGHBOURS`: "Strip Club Villa", "Club 18+ Resort",
 *    "Midnight Club Resort", "Players Club Resort");
 *  - T-312: the name with every "club" taken out is not restricted to the
 *    core tagger and has no word on `STAY_ADULT_WORDS` (sex, ecstasy, molly,
 *    cocaine, 420, vape, spirits, burlesque, nudist, lust, xxx, erotic,
 *    fetish, cannabis, weed, hash; T-314: karaoke, tantra, libertine, ibiza)
 *    or "after hours";
 *  - the full name with only those forgiven club words taken out reads as
 *    nothing bar-like or restricted (`restricted`: the caller's reading, the
 *    core tagger, the name shape, the ask reads and the venue lists);
 *  - and something is left beyond the stay words and "beach" ("Beach Club",
 *    "The Club Resort" are not names enough).
 * Returned as `phraseFold` forms ("&" kept), for the strict excusing match.
 */
export function ownStayNames(
  names: readonly string[],
  restricted: (folded: string) => boolean,
): string[] {
  const out = new Set<string>();
  for (const n of names) {
    if (n.length === 0 || n.length > 60) continue;
    const f = phraseFold(n).replace(/^the /, '');
    const words = f.split(' ').filter((w) => w.length > 0);
    if (words.filter((w) => w !== '&').length < 2) continue;
    if (restrictedVenueIn(f) !== undefined || namesAdultsOnlyStay(f)) continue;
    let ok = true;
    const forgiven = new Set<number>();
    words.forEach((w, k) => {
      if (!STAY_CLUB_WORDS.has(w)) return;
      const prev = words[k - 1];
      const next = words[k + 1];
      if (
        (prev !== undefined && CLUB_RESTRICTED_NEIGHBOURS.has(prev)) ||
        (next !== undefined && CLUB_RESTRICTED_NEIGHBOURS.has(next))
      ) {
        ok = false;
        return;
      }
      const tail = words.slice(k + 1);
      const last = tail.every((t) => CLUB_TAIL_WORDS.has(t));
      const first =
        k === 0 && tail.some((t) => STAY_NAME_WORDS.has(t) && t !== 'the' && t !== 'and');
      if (last || first) forgiven.add(k);
      else ok = false;
    });
    if (!ok) continue;
    // T-312: the name with every "club" taken out is restricted to the core tagger, or says
    // an adult word ("Club Sex Resort", "Sex Club Resort", "Club Ecstasy Resort")
    const noClub = words.filter((w) => !STAY_CLUB_WORDS.has(w) && w !== '&');
    if (safety.isRestrictedContent(safety.detectContentTags(noClub.join(' ')))) continue;
    if (noClub.some((w) => STAY_ADULT_WORDS.has(w) || STAY_ADULT_WORDS.has(w.replace(/s$/, ''))))
      continue;
    // T-314 item 5: "after hours" (also "after-hours", "afterhours")
    if (/\bafter ?-?hours?\b/u.test(noClub.join(' '))) continue;
    // r2 #1: any other restricted word in the name rejects it: the core tagger reads the full
    // name with each "club" read as "inn" ("Vape Club Inn", "Club Sex Resort")
    const asInn = words.map((w) => (STAY_CLUB_WORDS.has(w) ? 'inn' : w)).join(' ');
    if (safety.isRestrictedContent(safety.detectContentTags(asInn))) continue;
    // r2 #1: and it must say it is a place to stay
    if (!hasStayWord(words)) continue;
    const rest = words.filter((_w, k) => !forgiven.has(k));
    if (rest.every((w) => STAY_NAME_WORDS.has(w) || CLUB_TAIL_WORDS.has(w))) continue;
    if (restricted(rest.join(' ')) || restricted(rest.filter((w) => w !== '&').join(' '))) continue;
    out.add(f);
  }
  return [...out];
}

/** A bundled benign name's excusing forms (`phraseFold`, no leading "the"), never a listed venue. */
function benignFormsOf(p: BenignPlace): string[] {
  return [p.name, ...p.aliases]
    .map((a) => phraseFold(a).replace(/^the /, ''))
    .filter((v) => v.length > 0 && restrictedVenueIn(v) === undefined);
}

let restaurantForms: ReadonlySet<string> | undefined;

/** Every bundled restaurant-kind form (any country): a reply-side read keeps reading these. */
function bundledRestaurantForms(): ReadonlySet<string> {
  restaurantForms ??= new Set(
    Object.values(BENIGN_PLACE_NAMES)
      .flat()
      .filter((p) => p.kind === 'restaurant')
      .flatMap(benignFormsOf),
  );
  return restaurantForms;
}

/**
 * T-320 r1 #3 (SAFETY §2.7.1 E): the benign place names for a trip, keyed by
 * its country like `RESTRICTED_VENUES`: the bundled names for `country` (ISO
 * code) plus the group's own vetted stays (`own`, from `ownStayNames`). A
 * trip with no country reads none of the bundled names (fails closed); its
 * own stays still count.
 */
export function benignNamesFor(country: string | undefined, own: readonly string[]): string[] {
  const bundled =
    country === undefined
      ? []
      : (BENIGN_PLACE_NAMES[country.toUpperCase()] ?? []).flatMap(benignFormsOf);
  return [...new Set([...bundled, ...own])];
}

/**
 * The benign names an outbound screen or a reply-side read leaves out:
 * `names` without the bundled restaurants ("Mudjin Bar & Grill" in prose is
 * read as written), so the resorts and the group's own stays.
 */
export function replyBenignNames(names: readonly string[]): string[] {
  const restaurants = bundledRestaurantForms();
  return names.filter((n) => !restaurants.has(phraseFold(n).replace(/^the /, '')));
}

/**
 * A folded phrase as a pattern over normalised text: an apostrophe inside a
 * word, and only the strict name separator between words
 * (`safety.namePhrasePattern`, r1 #1: never a sentence, clause or line break).
 */
function phrasePattern(phrase: string): string {
  return safety.namePhrasePattern(phrase);
}

const benignRegexCache = new Map<string, RegExp>();

/** One regex for a list of folded phrases, longest first, whole words, any case. */
function phrasesRegex(phrases: readonly string[]): RegExp | undefined {
  if (phrases.length === 0) return undefined;
  const sorted = [...new Set(phrases)].sort((a, b) => b.length - a.length);
  const key = sorted.join('|');
  const hit = benignRegexCache.get(key);
  if (hit !== undefined) return hit;
  const re = new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${sorted.map(phrasePattern).join('|')})(?![\\p{L}\\p{N}])`,
    'giu',
  );
  if (benignRegexCache.size > 200) benignRegexCache.clear();
  benignRegexCache.set(key, re);
  return re;
}

export interface BenignBlankOptions {
  /**
   * `ask` (default): every name in `own`, resorts and restaurants (a
   * member's ask about "Mudjin Bar & Grill" is not a bar ask). `reply`: the
   * bundled restaurants left out (`replyBenignNames`), for text the model
   * wrote: a restaurant with "bar" in its name keeps being read as written.
   */
  readonly scope?: 'ask' | 'reply';
  /**
   * The trip's benign place names (`benignNamesFor`: the bundled names for
   * the trip's country and the group's own vetted stays). r1 #3: nothing is
   * blanked without them.
   */
  readonly own?: readonly string[];
  /**
   * Names never blanked from: a benign form that sits inside one of these
   * (folded) is left alone (SC-25: a remembered dropped "Grace Bay Club
   * Lounge" keeps "grace bay club" readable in the ask).
   */
  readonly keep?: readonly string[];
}

/**
 * T-320 (SAFETY §2.7.1 E): `text` with every benign place name blanked to a
 * space, everything else as written (after `safety.normalizeText`): case,
 * punctuation, digits, "18+", "2am", "?" all stay, so every ask-level and
 * reply-level night-out read runs on it unchanged. Whole words only; a
 * listed restricted venue is never blanked; a bar or drink word next to a
 * name stays ("grace bay club bar" → "  bar", "the lounge at ocean club" →
 * "the lounge at  ").
 */
export function withoutBenignPlaces(text: string, opts: BenignBlankOptions = {}): string {
  const keep = (opts.keep ?? []).map((k) => ` ${venueFold(k)} `);
  const own = opts.own ?? [];
  const forms = (opts.scope === 'reply' ? replyBenignNames(own) : own)
    .map((f) => phraseFold(f).replace(/^the /, ''))
    .filter((f) => f.length > 0 && !keep.some((k) => k.includes(` ${venueFold(f)} `)));
  const re = phrasesRegex(forms);
  if (re === undefined) return text;
  // T-312: an invisible character between two letters is kept: a name never matches across it
  const norm = safety.normalizeText(text, { keepJoins: true });
  re.lastIndex = 0;
  if (!re.test(norm)) return text;
  re.lastIndex = 0;
  return norm.replace(re, ' ');
}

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
    // T-310: everyday words one or two edits from a listed name's word ("danny buys",
    // "captain oats", "jacks snack", "bench buggy", "turks heat"), never that name
    'buy buys bought oat oats snack snacks bench benches bamboo heat hear heal held hand ' +
    'fire fires hang ' +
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

/**
 * The one ordinary-word guard of every misspelling match (SC-20's list match,
 * `restrictedVenueIn`, and SC-25's dropped-name match, `oneEditNamed`; T-310):
 * a word of `window` that differs from its word in `formWords` is an ordinary
 * word as written (`ordinaryWord`): "danny buys", "jack's shark", "captain
 * oats", "jacks snack", "bench buggy", "coco bay", "infinity pool" are those
 * words, not a misspelt name. `exempt`: words a listed venue's own exact
 * aliases use ("boys" in "Danny Boys"), which never count as ordinary here.
 */
export function editLandsOnOrdinaryWord(
  window: readonly string[],
  formWords: readonly string[],
  exempt: ReadonlySet<string> = new Set(),
): boolean {
  return window.some((w, k) => w !== formWords[k] && !exempt.has(w) && ordinaryWord(w));
}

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

/**
 * T-364: a word that says nothing of one place on its own, for the sentence
 * salvage's shared-word check: an ordinary word (`ordinaryWord`), a word of a
 * member's name or alias, or a word of an area (`ctx.areas`, `KNOWN_AREAS`).
 * A lodging's words are NOT plain: a bar dropped "at the palms" and a kept
 * "the palms has a pool" share a place.
 */
export function plainWordFor(ctx: DroppedNameContext = {}): (word: string) => boolean {
  const own = new Set(
    [...(ctx.exclude ?? []), ...(ctx.areas ?? []), ...Object.values(KNOWN_AREAS).flat()]
      .flatMap((n) => venueFold(n).split(' '))
      .filter((w) => w.length > 0),
  );
  return (word) => {
    const w = venueFold(word);
    return w.length === 0 || own.has(w) || ordinaryWord(w);
  };
}

/** What the forms of a dropped name are read against (SC-25 r2). */
export interface DroppedNameContext {
  /** The group's member names and aliases: never a dropped place's name alone. */
  readonly exclude?: readonly string[];
  /** Area and zone names (trip city, activity and lodging places, fare zones, the marker's own area). */
  readonly areas?: readonly string[];
  /** Names whose first word is never a dropped name alone: the group's lodging, the reply's kept places. */
  readonly kept?: readonly string[];
  /**
   * T-314 item 1: the group's own lodging names (with `KNOWN_LODGINGS`): a dropped name's
   * form that IS one is excused only by "the pool / the beach / our room at …".
   */
  readonly lodgings?: readonly string[];
  /**
   * T-364 r1 #5: the group's own stay names and the trip country's bundled benign resorts
   * (`ownStaysOf`, plus the lodging activity names). A dropped name that is one of these and
   * then only a bar word ("Seven Stars Bar", "Grace Bay Club Lounge") is that stay's bar: the
   * stay name alone in prose is the stay ("breakfast at seven stars is great"), held only with
   * a nightlife or drink word in the sentence ("seven stars tonight for drinks").
   */
  readonly stays?: readonly string[];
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
  /** T-314 item 1: lodging names, folded ("seven stars"): see `DroppedNameContext.lodgings`. */
  readonly lodgings?: readonly string[];
  /** T-364 r1 #5: the stay a dropped bar is inside, folded: see `DroppedNameContext.stays`. */
  readonly stays?: readonly string[];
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
    lodgings: [...new Set(forms.flatMap((f) => f.lodgings ?? []))],
    stays: [...new Set(forms.flatMap((f) => f.stays ?? []))],
  };
}

/** Words a stay's name may end in that the bar inside it does not repeat ("Seven Stars Resort"). */
const STAY_TAIL =
  /\s+(?:resorts?|hotels?|inn|villas?|suites|lodge|house|apartments|residences|condos|spa|and spa)$/u;

/**
 * T-364 r1 #5: the stay `base` (a folded dropped name) is the bar of: one of `stays` (with or
 * without its stay word) followed only by bar words ("seven stars bar", "grace bay club lounge").
 */
function stayOfBar(base: string, stays: readonly string[] | undefined): string | undefined {
  for (const raw of stays ?? []) {
    const full = venueFold(raw).replace(/^the /, '');
    for (const s of new Set([full, full.replace(STAY_TAIL, '')])) {
      if (s.length < 3 || !base.startsWith(`${s} `)) continue;
      const rest = base.slice(s.length + 1).split(' ');
      if (rest.length > 0 && rest.every((w) => KIND_LAST.has(w))) return s;
    }
  }
  return undefined;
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
  // T-314 item 1: the lodgings a form may be (the bundled ones and the group's own)
  const lodgings = [
    ...new Set(
      [...Object.values(KNOWN_LODGINGS).flat(), ...(ctx.lodgings ?? [])]
        .map((a) => venueFold(a).replace(/^the /, ''))
        .filter((a) => a.length >= 3),
    ),
  ];
  const stay = stayOfBar(base, ctx.stays); // T-364 r1 #5
  if (words.length === 1 && ordinaryWord(base))
    return {
      ...NO_DROPPED_FORMS,
      // a member's name is never matched as capitalised or after "at" / "to" alone
      guarded: ex.has(base) ? [] : trailingSForms(base),
      venue: [{ form: base, kind: ex.has(base) ? 'member' : 'name' }],
      places,
      lodgings,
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
    lodgings,
    ...(stay !== undefined ? { stays: [stay] } : {}),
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
  norm: string,
  toks: readonly Tok[],
  i: number,
  n: number,
  places: readonly string[],
): boolean {
  const form = toks.slice(i, i + n).map((t) => t.fold);
  return places.some((p) => {
    const pw = p.split(' ');
    if (!(pw.length > n && form.every((w, j) => pw[j] === w) && spells(toks, i, pw))) return false;
    // T-320 r1 #1: an excuse, so the place's words are one name ("Blue Hills"), never
    // across a sentence or line break ("at Blue. Hills are…")
    for (let k = i; k < i + pw.length - 1; k += 1) {
      const a = toks[k]!;
      const b = toks[k + 1]!;
      if (a.raw === b.raw && a.at === b.at) continue; // parts of one written word
      if (!safety.nameSeparatorOk(norm.slice(a.end, b.at), a.raw)) return false;
    }
    return true;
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
    if (runsIntoPlace(norm, toks, i, 1, places)) continue;
    let j = i - 1;
    if (toks[j]?.fold === 'the') j -= 1;
    const named =
      capitalisedMid(norm, t) ||
      GUARD_BEFORE.has(toks[j]?.fold ?? '') ||
      GUARD_AFTER.has(toks[i + 1]?.fold ?? '');
    if (!named) continue;
    // T-311: a time, count, colour, sky or surface reading ("meet at seven", "dinner at
    // seven tonight") is held only with a nightlife or drink word in the sentence
    if (everydayReading(norm, toks, i, 1) && !nightTieBreak(norm, t)) continue;
    return true;
  }
  return false;
}

/** r3: words right after a form that use it as a venue ("coco is fun", "seven opens at 9"). */
const VENUE_AFTER: ReadonlySet<string> = new Set(
  // T-311: serves, pours, plays ("coco serves food till late")
  'is has does opens open closes gets stays was will tonight tomorrow later till until serves pours plays'.split(
    ' ',
  ),
);
/** r3: words right before it ("try coco", "head to coco", "meet at coco"). */
const VENUE_BEFORE: ReadonlySet<string> = new Set([
  'at',
  'to',
  'try',
  'hit',
  'visit',
  // T-311: list and coordinator positions ("pizza or coco", "dinner then coco", "we could do
  // coco", "book coco", "love coco", "near coco"); "back to" is "to"
  'or',
  'and',
  'then',
  'do',
  'book',
  'love',
  'near',
  // T-314 item 2: "everyone likes coco"
  'likes',
]);
/** After a word before: the form must end there ("at coco, then…"), not run on ("at Coco Bistro"). */
const FORM_ENDS: ReadonlySet<string> = new Set(
  'for with and or then after before first instead it on by around near so but if again too now today this tonight tomorrow later there'.split(
    ' ',
  ),
);
/** T-311: words right after a form at a sentence start that use it as a venue ("coco after dinner"). */
const START_THEN: ReadonlySet<string> = new Set(['after', 'before', 'then', 'first', 'instead']);
/** r3: nightlife or time-of-night words a `place` form also needs in its sentence. */
const NIGHT_WORDS: ReadonlySet<string> = new Set(
  'lively tonight late drinks drink cocktail cocktails music dj party dancing rum beer shots nightlife bar'.split(
    ' ',
  ),
);
const NIGHT_PHRASES = ['open till', 'open until', 'open late', 'happy hour'];
/**
 * T-311: the nightlife or drink words that decide a sentence that reads both
 * as a venue and as an everyday word, and that an area or lodging form needs:
 * `NIGHT_WORDS` without "tonight" and "late" alone ("grace bay is lovely
 * tonight", "seven is too late for the kids" are not a night out), plus "late
 * night" and the core tagger's restricted words.
 */
const TIE_NIGHT_WORDS: ReadonlySet<string> = new Set(
  [...NIGHT_WORDS].filter((w) => w !== 'tonight' && w !== 'late'),
);
const TIE_NIGHT_PHRASES = [...NIGHT_PHRASES, 'late night', 'till late', 'until late'];
/**
 * T-314 item 1: words that read the form as a venue in a tie ("blue is her
 * favourite spot", "grace bay is the spot tonight", "head to seven stars
 * tonight"): spot, place, vibe, "the move", "head to".
 */
const TIE_VENUE_WORDS: ReadonlySet<string> = new Set(
  'spot spots place places vibe vibes'.split(' '),
);
const TIE_VENUE_PHRASES = ['the move', 'head to', 'heading to', 'head over to'];

/**
 * The sentence around the words `t` to `last` (from the last end mark before
 * them to the next one after), as written; with `blank`, those words are
 * spaces (the form's own "club" or "bar" never decides its sentence).
 */
function sentenceOf(norm: string, t: Tok, last: Tok = t, blank = false): string {
  const before = norm.slice(0, t.at);
  const start = Math.max(...['.', '!', '?', '\n', ';'].map((c) => before.lastIndexOf(c))) + 1;
  const rest = norm.slice(last.end);
  const ends = ['.', '!', '?', '\n', ';'].map((c) => rest.indexOf(c)).filter((x) => x >= 0);
  const end = ends.length > 0 ? last.end + Math.min(...ends) : norm.length;
  if (!blank) return norm.slice(start, end);
  return `${norm.slice(start, t.at)} ${norm.slice(last.end, end)}`;
}

/**
 * T-311: the sentence around `t` has a nightlife or drink word other than
 * "tonight" or "late" alone (`TIE_NIGHT_WORDS`, "late night", "open late",
 * "happy hour", or a restricted word to the core tagger).
 */
function nightTieBreak(norm: string, t: Tok, last: Tok = t): boolean {
  const s = sentenceOf(norm, t, last, true);
  const f = ` ${venueFold(s)} `;
  return (
    nightWordIn(norm, t, last) ||
    // T-314 item 1: spot, place, vibe, "the move", "head to" read it as a venue
    [...TIE_VENUE_WORDS].some((w) => f.includes(` ${w} `)) ||
    TIE_VENUE_PHRASES.some((p) => f.includes(` ${p} `))
  );
}

/**
 * T-364 r2 #3: the night readings of the family's own stay beside its dropped bar, besides the
 * drink and nightlife words: tonight, "the spot", "the move", "gets going", "after dark", or a
 * 9pm-to-4am clock time ("seven stars is the spot tonight", "seven stars gets going after 10").
 */
const STAY_NIGHT_PHRASES = [
  'tonight',
  'the spot',
  'the move',
  'gets going',
  'get going',
  'after dark',
];
function stayNightIn(norm: string, t: Tok, last: Tok = t): boolean {
  const s = sentenceOf(norm, t, last, true);
  const f = ` ${venueFold(s)} `;
  return STAY_NIGHT_PHRASES.some((p) => f.includes(` ${p} `)) || nightClockIn(s);
}

/**
 * T-364 r1 #5: only the nightlife or drink words of `nightTieBreak` (no venue words): what the
 * family's own stay needs beside its name to be read as its bar ("seven stars tonight for
 * drinks"); "head to seven stars tonight" is the stay.
 */
function nightWordIn(norm: string, t: Tok, last: Tok = t): boolean {
  const s = sentenceOf(norm, t, last, true);
  const f = ` ${venueFold(s)} `;
  return (
    [...TIE_NIGHT_WORDS].some((w) => f.includes(` ${w} `)) ||
    TIE_NIGHT_PHRASES.some((p) => f.includes(` ${p} `)) ||
    safety.isRestrictedContent(safety.detectContentTags(s))
  );
}

// ---------- T-311: everyday readings of a dropped name's everyday form ----------

const NUMBER_WORDS: ReadonlySet<string> = new Set(
  'one two three four five six seven eight nine ten eleven twelve twenty thirty forty fifty hundred'.split(
    ' ',
  ),
);
const COLOUR_WORDS: ReadonlySet<string> = new Set(
  'pink blue red green gold golden silver black white yellow orange purple grey gray brown turquoise aqua azure teal indigo violet coral ivory'.split(
    ' ',
  ),
);
/** Before a number word: it is a clock time or a count ("at seven", "by seven", "six or seven"). */
const TIME_BEFORE: ReadonlySet<string> = new Set(
  'at by around till until before after from between past about til'.split(' '),
);
/** After a number word: a clock time or a count ("seven o'clock", "seven of us", "seven pm"). */
const TIME_AFTER: ReadonlySet<string> = new Set(
  'oclock am pm ish sharp thirty fifteen fortyfive of people kids adults guests nights days hours minutes mins hrs weeks rooms seats tickets'.split(
    ' ',
  ),
);
const MEALS: ReadonlySet<string> = new Set('breakfast brunch lunch dinner supper'.split(' '));
/** Before a colour word: it describes ("is blue", "so blue", "looks blue"). */
const COLOUR_BEFORE: ReadonlySet<string> = new Set(
  'is are was were looks look looking looked so very too really super more most bright deep dark light pale all turned turns gone'.split(
    ' ',
  ),
);
/** In a colour word's sentence: it is the colour ("her favourite colour", "in the photos"). */
const COLOUR_CONTEXT: ReadonlySet<string> = new Set(
  'colour color colours colors favourite favorite shade shades hue photo photos pictures pics wear wearing wore dress shirt outfit paint painted look looks'.split(
    ' ',
  ),
);
/** Words after a colour word that are not a noun it describes. */
const NOT_A_NOUN: ReadonlySet<string> = new Set([
  ...FORM_ENDS,
  ...VENUE_AFTER,
  'are',
  'a',
  'an',
  'the',
  'is',
  's',
  'in',
  'at',
  'to',
  'of',
  'from',
  'we',
  'you',
  'they',
  'i',
  'he',
  'she',
]);
/** Before "the sunset" that make it a place, not the sky ("meet at the Sunset"). */
const SKY_PLACE_BEFORE: ReadonlySet<string> = new Set(
  'at to from called named try hit visit book'.split(' '),
);
/** "the deck has / is" + one of these: the surface, not a bar ("the deck is shaded"). */
const DECK_THINGS: ReadonlySet<string> = new Set(
  'shaded shady shade sunny sun wet dry slippery hot warm cool covered windy breezy chairs chair loungers lounger umbrellas umbrella tables table seats seating benches bench hammocks hammock cushions towels railings steps stairs wood wooden'.split(
    ' ',
  ),
);
const DECK_FILLER: ReadonlySet<string> = new Set(
  'a an the some lots lot of plenty great comfy nice big so very nicely fully partly in too really'.split(
    ' ',
  ),
);
/** In a "somewhere" sentence: the indefinite place, not a bar named Somewhere. */
const INDEFINITE_CONTEXT: ReadonlySet<string> = new Set(
  'nowhere anywhere everywhere elsewhere than'.split(' '),
);

/** The word folds of `toks` from `i` to `j` (exclusive), skipping none. */
const foldAt = (toks: readonly Tok[], i: number): string => toks[i]?.fold ?? '';

/**
 * T-311 (SAFETY §2.7.1 E): the everyday form at `i` (of `n` words) reads as
 * the everyday word, not a venue:
 *  - a number word next to a time, count or meal context: after at, by,
 *    around, till, until, before, after, from, between, past, about, or
 *    another number ("six or seven"); before o'clock, am, pm, ish, sharp, of,
 *    people, kids, nights, minutes and the like; "seven for dinner"; "seven
 *    is too early / late": "meet at seven", "seven of us";
 *  - a colour word after is, are, looks, so, very and the like, after
 *    another colour ("white, blue"; "turquoise and blue"), before a noun
 *    ("blue water"), or in a
 *    sentence about colours, clothes or photos ("blue is her favourite
 *    colour", "blue will look great in the photos");
 *  - "sunset" / "sunrise" as the sky or the time of day: "the sunset" (not
 *    after at, to, from, called, named, try, hit, visit, book), after a time
 *    word or "for" with no "the" ("dinner at sunset", "back by sunset"),
 *    "sunset was / were", "sunset (tonight) is at / around <time>";
 *  - "the deck" with has / is and then furniture, shade or weather ("the deck
 *    is shaded", "the deck has chairs");
 *  - "somewhere" / "anywhere" in a sentence with nowhere, anywhere,
 *    everywhere, elsewhere or than ("somewhere is better than nowhere").
 */
function everydayReading(norm: string, toks: readonly Tok[], i: number, n: number): boolean {
  if (n !== 1) return false;
  const t = toks[i]!;
  // capitalised mid-sentence ("we loved Blue", "dinner at Seven") is the name, never the word
  if (capitalisedMid(norm, t)) return false;
  const w = t.stem;
  const bare = NUMBER_WORDS.has(w) || COLOUR_WORDS.has(w) ? w : w.replace(/s$/, '');
  const prev = foldAt(toks, i - 1);
  const prev2 = foldAt(toks, i - 2);
  const next = foldAt(toks, i + 1);
  const next2 = foldAt(toks, i + 2);
  const next3 = foldAt(toks, i + 3);
  const isNum = (x: string): boolean => NUMBER_WORDS.has(x) || /^\d/.test(x);
  if (NUMBER_WORDS.has(bare)) {
    if (TIME_BEFORE.has(prev) || isNum(prev)) return true;
    if ((prev === 'or' || prev === 'and' || prev === 'to') && isNum(prev2)) return true;
    if (TIME_AFTER.has(next) || isNum(next)) return true;
    if ((next === 'or' || next === 'and' || next === 'to') && isNum(next2)) return true;
    if (next === 'for' && MEALS.has(next2 === 'the' ? next3 : next2)) return true;
    if (next === 'is' && next2 === 'too' && /^(?:early|late|soon)$/.test(next3)) return true;
    if (
      next === 'is' &&
      /^(?:early|late|fine|ok|okay|good|perfect|great)$/.test(next2) &&
      MEALS.has(next3 === 'for' ? foldAt(toks, i + 4) : next3)
    )
      return true;
    return false;
  }
  if (COLOUR_WORDS.has(bare)) {
    if (COLOUR_BEFORE.has(prev) || COLOUR_WORDS.has(prev)) return true;
    if ((prev === 'and' || prev === 'or') && (COLOUR_WORDS.has(prev2) || COLOUR_BEFORE.has(prev2)))
      return true;
    const adjacent =
      toks[i + 1] !== undefined && /^[ \t-]+$/u.test(norm.slice(t.end, toks[i + 1]!.at));
    if (adjacent && next.length > 0 && !NOT_A_NOUN.has(next) && !t.poss) return true;
    const f = ` ${venueFold(sentenceOf(norm, t))} `;
    return [...COLOUR_CONTEXT].some((c) => f.includes(` ${c} `));
  }
  if (bare === 'sunset' || bare === 'sunrise') {
    if (prev === 'the' && !SKY_PLACE_BEFORE.has(prev2)) return true;
    // the time of day: "dinner at sunset", "back by sunset", "till sunset"
    if (TIME_BEFORE.has(prev) || prev === 'for') return true;
    if (next === 'was' || next === 'were') return true;
    const k = /^(?:tonight|today|tomorrow)$/.test(next) ? i + 2 : i + 1;
    if (
      foldAt(toks, k) === 'is' &&
      /^(?:at|around|about|after|before|by)$/.test(foldAt(toks, k + 1))
    )
      return true;
    return false;
  }
  if (bare === 'deck') {
    if (next !== 'is' && next !== 'has' && next !== 'gets') return false;
    for (let k = i + 2; k < Math.min(toks.length, i + 6); k += 1) {
      const x = foldAt(toks, k);
      if (DECK_THINGS.has(x)) return true;
      if (!DECK_FILLER.has(x)) return false;
    }
    return false;
  }
  if (bare === 'somewhere' || bare === 'anywhere') {
    // T-314 item 2: "then somewhere for lunch", "somewhere else": the indefinite place
    if (next === 'for' || next === 'else') return true;
    const f = ` ${venueFold(sentenceOf(norm, t))} `;
    return [...INDEFINITE_CONTEXT].some((c) => c !== bare && f.includes(` ${c} `));
  }
  return false;
}

/** T-311: the text between two words is a list separator (",", "/", "&", "+", ", and", ", or"). */
function listSeparated(norm: string, a: Tok | undefined, b: Tok | undefined): boolean {
  if (a === undefined || b === undefined) return false;
  return /^[ \t]*[,/&+][ \t]*$/u.test(norm.slice(a.end, b.at));
}

/** T-311: a known place starts at word `k` (an area, a lodging, a kept place). */
function placeStartsAt(toks: readonly Tok[], k: number, places: readonly string[]): boolean {
  let s = k;
  if (foldAt(toks, s) === 'the') s += 1;
  return places.some((p) => spells(toks, s, p.split(' ')));
}

/** T-311: a known place ends at word `k` ("aziza" in "aziza & coco"). */
function placeEndsAt(toks: readonly Tok[], k: number, places: readonly string[]): boolean {
  return places.some((p) => {
    const pw = p.split(' ');
    return k - pw.length + 1 >= 0 && spells(toks, k - pw.length + 1, pw);
  });
}

/** The words from `i` spell `phrase`, its last word also with a plural "s" ("the cocos"). */
function spellsOrPlural(
  toks: readonly Tok[],
  i: number,
  phrase: readonly string[],
): 'yes' | 'plural' | 'no' {
  if (spells(toks, i, phrase)) return 'yes';
  const last = toks[i + phrase.length - 1];
  if (last === undefined || last.poss) return 'no';
  const head = phrase.slice(0, -1);
  if (!head.every((w, j) => toks[i + j]?.fold === w)) return 'no';
  return last.fold === `${phrase.at(-1)!}s` ? 'plural' : 'no';
}

/**
 * T-314 item 1: the form at `i` reads as the lodging itself: "the pool at",
 * "the beach at", "our room at" (plurals too) right before it ("the pool at
 * seven stars opens at 8").
 */
function stayReading(toks: readonly Tok[], i: number): boolean {
  const at = foldAt(toks, i - 1);
  const thing = foldAt(toks, i - 2);
  const det = foldAt(toks, i - 3);
  if (at !== 'at') return false;
  if (/^(?:pool|pools|beach|beaches)$/u.test(thing)) return det === 'the';
  if (/^(?:room|rooms)$/u.test(thing)) return det === 'our';
  return false;
}

/**
 * r3 + T-311 (SAFETY §2.7.1 E): a form that is not distinctive alone
 * (`VenueForm`) used as a venue. The frames:
 *  - directly followed by "'s", is, has, does, opens, closes, gets, stays,
 *    was, will, tonight, tomorrow, later, till, until, serves, pours, plays
 *    or "at <time>";
 *  - directly after at, to, try, hit, visit, "check out" (r3), or (T-311)
 *    or, and, then, do, book, love, near, "pick is", where the form ends
 *    there ("pizza or coco", "we could do coco", "my pick is coco");
 *  - T-311: at a sentence start, directly followed by "," or "?" ("coco?
 *    yes", "coco, 5 min away"); after a list separator (",", "/", "&",
 *    "+") where the form ends ("aziza, coco, or da conch shack", "aziza /
 *    coco"); or at a sentence start followed by after, before, then, first
 *    or instead ("coco after dinner");
 *  - T-311: beside a known place across a list separator or "and" / "or"
 *    ("coco & the palms");
 *  - T-311: plural after "the" ("the cocos are fun");
 *  - written ALL CAPS.
 * Never when it runs on into a known area or lodging ("Blue Hills", "Seven
 * Stars"). A `place` form needs a nightlife word in its sentence too
 * (T-311: "tonight" or "late" alone is not enough: "grace bay is lovely
 * tonight"); a `member` form counts only after try, hit, visit, head to, go
 * to or check out. T-311: when the sentence also reads the form as an
 * everyday word (`everydayReading`: a time or count, a colour, the sky, the
 * deck's surface, an indefinite place), it is held only with a nightlife or
 * drink word in the sentence (`nightTieBreak`).
 */
function venueUsed(
  norm: string,
  toks: readonly Tok[],
  forms: readonly VenueForm[],
  places: readonly string[],
  lodgings?: readonly string[],
  stays?: readonly string[],
): boolean {
  for (const v of forms) {
    const fw = v.form.split(' ');
    const n = fw.length;
    for (let i = 0; i + n <= toks.length; i += 1) {
      const spelt = spellsOrPlural(toks, i, fw);
      if (spelt === 'no') continue;
      if (runsIntoPlace(norm, toks, i, n, places)) continue;
      const first = toks[i]!;
      const last = toks[i + n - 1]!;
      const next = toks[i + n];
      const gap = next === undefined ? '' : norm.slice(last.end, next.at);
      const adjacent = next !== undefined && /^[ \t]+$/u.test(gap);
      const nextFold = adjacent ? next.fold : '';
      const markAfter = next === undefined ? norm.slice(last.end) : gap;
      const after =
        last.poss ||
        VENUE_AFTER.has(nextFold) ||
        // T-314 item 1: "at" a time, a number word too ("seven at seven")
        (nextFold === 'at' &&
          (/^(?:\d|noon$|midnight$)/.test(toks[i + n + 1]?.fold ?? '') ||
            NUMBER_WORDS.has(toks[i + n + 1]?.fold ?? ''))) ||
        // T-314 item 2: "coco or bust", "coco > the others", "coco: 5 min", "coco - 5 min",
        // "coco (5 min)"
        (nextFold === 'or' && foldAt(toks, i + n + 1) === 'bust') ||
        /^[ \t]*(?:[:>(]|[-–—][ \t])/u.test(markAfter);
      const endsHere = !adjacent || VENUE_AFTER.has(nextFold) || FORM_ENDS.has(nextFold);
      let j = i - 1;
      if (toks[j]?.fold === 'the') j -= 1;
      const prev = toks[j]?.fold ?? '';
      const prev2 = toks[j - 1]?.fold ?? '';
      const checkOut = prev === 'out' && prev2 === 'check';
      if (v.kind === 'member') {
        const goTo = prev === 'to' && /^(?:head|heading|go|going)$/.test(prev2);
        if (spelt === 'yes' && endsHere && (goTo || checkOut || /^(?:try|hit|visit)$/.test(prev)))
          return true;
        continue;
      }
      const pickIs = prev === 'is' && prev2 === 'pick';
      const howAbout = prev === 'about' && prev2 === 'how'; // T-314 item 2
      const before = endsHere && (VENUE_BEFORE.has(prev) || checkOut || pickIs || howAbout);
      const atStart = SENTENCE_START.test(norm.slice(0, first.at).replace(/[ \t]+$/u, ''));
      const afterSeparator = listSeparated(norm, toks[i - 1], first);
      const punctAfter = /^[ \t]*[,?]/u.test(markAfter);
      const listed =
        (atStart && punctAfter) ||
        (afterSeparator && (punctAfter || endsHere)) ||
        (atStart && adjacent && START_THEN.has(nextFold));
      const besidePlace =
        ((listSeparated(norm, last, next) || nextFold === 'and' || nextFold === 'or') &&
          placeStartsAt(toks, i + n + (listSeparated(norm, last, next) ? 0 : 1), places)) ||
        ((afterSeparator || prev === 'and' || prev === 'or') &&
          placeEndsAt(toks, afterSeparator ? i - 1 : j - 1, places));
      const plural = spelt === 'plural' && toks[i - 1]?.fold === 'the';
      const caps = toks
        .slice(i, i + n)
        .every((t) => /\p{Lu}/u.test(t.raw) && !/\p{Ll}/u.test(t.raw));
      if (spelt === 'plural' && !plural && !caps) continue;
      if (!(after || before || listed || besidePlace || plural || caps)) continue;
      // T-364 r1 #5: the family's own stay (or a bundled resort) whose bar was dropped: the stay
      // name alone is the stay, held only beside a nightlife or drink word
      if ((stays ?? []).includes(v.form)) {
        if (!nightWordIn(norm, first, last) && !stayNightIn(norm, first, last)) continue;
        return true;
      }
      // T-314 item 1: a form that IS a lodging (the bar shared its name) is excused only by
      // "the pool / the beach / our room at …"
      if ((lodgings ?? []).includes(v.form)) {
        if (stayReading(toks, i)) continue;
        return true;
      }
      if (v.kind === 'place') {
        // T-311: an area or lodging needs a nightlife word other than "tonight" alone
        if (!nightTieBreak(norm, first, last)) continue;
        return true;
      }
      if (everydayReading(norm, toks, i, n) && !nightTieBreak(norm, first, last)) continue;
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
      if (editLandsOnOrdinaryWord(window, formWords)) continue;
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
  if (
    forms.venue.length > 0 &&
    venueUsed(norm, toks, forms.venue, forms.places, forms.lodgings, forms.stays)
  )
    return true;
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
  /** Multi-word forms of 9 or more letters, for the one- and two-edit match. */
  readonly fuzzy: readonly string[];
  /** T-324: words of the venue's exact aliases ("boys"), never "ordinary" in its edit guard. */
  readonly exempt: ReadonlySet<string>;
  /** T-324: short forms ("dannys", "danny b", "d buoys"), counted only with a cue (`shortVenueFormIn`). */
  readonly short: readonly string[];
  /** T-324: the first words of those short forms (a member's name there is not enough with "tonight"). */
  readonly shortFirst: ReadonlySet<string>;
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

/** T-324: first names on `NOT_ALONE` a listed venue may open with ("Danny Buoy's", "Jack's Shack"). */
const VENUE_FIRST_NAMES: ReadonlySet<string> = new Set([
  'danny',
  'dannys',
  'jack',
  'jacks',
  'noah',
  'noahs',
]);

/**
 * T-324: a listed venue's short forms, from each multi-word name or alias
 * whose first word is a name (4+ letters, letters only, not an ordinary word
 * unless it is a first name on `VENUE_FIRST_NAMES`, not the first word of a
 * known area or lodging): the first word's possessive ("dannys"), the first
 * word and the second word's initial ("danny b", "danny bs") unless that
 * initial is "a" or "i" or the second word is a joiner, and the first initial
 * and the second word ("d buoys", "d buoy") when the second word is not an
 * ordinary word. Read only with a cue (`shortVenueFormIn`).
 */
function shortFormsOf(venue: RestrictedVenue): string[] {
  const areaFirsts = new Set(
    [...Object.values(KNOWN_AREAS).flat(), ...Object.values(KNOWN_LODGINGS).flat()].map(
      firstWordOf,
    ),
  );
  const out = new Set<string>();
  for (const a of [venue.name, ...venue.aliases]) {
    const words = venueFold(a).replace(/^the /, '').split(' ');
    const first = words[0] ?? '';
    const second = words[1];
    if (second === undefined || first.length < 4 || !/^[a-z]+$/.test(first)) continue;
    if (areaFirsts.has(first)) continue;
    if (ordinaryWord(first) && !VENUE_FIRST_NAMES.has(first)) continue;
    out.add(first.endsWith('s') ? first : `${first}s`);
    if (FUZZY_STOP.has(second) || !/^[a-z]/.test(second)) continue;
    if (!/^[ai]/.test(second)) {
      out.add(`${first} ${second[0]!}`);
      out.add(`${first} ${second[0]!}s`);
    }
    if (second.length >= 4 && !ordinaryWord(second))
      for (const s of trailingSForms(second)) out.add(`${first[0]!} ${s}`);
  }
  return [...out];
}

function allCompiled(): readonly Compiled[] {
  if (compiled !== undefined) return compiled;
  const out: Compiled[] = [];
  for (const [country, venues] of Object.entries(RESTRICTED_VENUES))
    for (const venue of venues) {
      const loose = [...new Set([venue.name, ...venue.aliases].flatMap(venueVariants))];
      const exactFolded = (venue.exactAliases ?? [])
        .map((a) => venueFold(a).replace(/^the /, ''))
        .filter((a) => a.length > 0);
      const exact = exactFolded.flatMap((a) => [a, `the ${a}`]);
      const short = shortFormsOf(venue);
      out.push({
        venue,
        country,
        variants: [...new Set([...loose, ...exact])],
        fuzzy: loose.filter(fuzzyForm),
        exempt: new Set(exactFolded.flatMap((a) => a.split(' '))),
        short,
        shortFirst: new Set(short.map((s) => s.split(' ')[0]!)),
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
  // T-310: "turk's head cactus" is the plant, not the brewery or its beer
  // (r1 #1: the excuse never reaches across a sentence or line break)
  const folded = withoutFoldBreaks(venueFoldKeepingBreaks(text).replace(NOT_VENUE_PHRASES, ' '));
  if (folded.length === 0) return undefined;
  const f = ` ${folded} `;
  for (const c of allCompiled()) if (c.variants.some((v) => f.includes(` ${v} `))) return c.venue;
  const words = folded.split(' ');
  for (const c of allCompiled())
    for (const form of c.fuzzy) {
      const n = form.split(' ').length;
      for (let i = 0; i + n <= words.length; i += 1)
        if (nearForm(words.slice(i, i + n), form, c.exempt)) return c.venue;
    }
  return undefined;
}

/** T-310: phrases that contain a listed alias and are never the venue (folded text). */
const NOT_VENUE_PHRASES = /\bturks? heads? (?:cactus|cacti|cactuses)\b/g;

/**
 * SC-20 r2 + T-310 + T-324: `window` is a misspelling of the listed form
 * `form` (same word count, every word with the same first letter, never
 * `FUZZY_NEVER`), and no changed word is an ordinary word
 * (`editLandsOnOrdinaryWord`, the one guard):
 *  - one edit in all (`oneEditOf`: "dany buoys", "danny buyos"), or
 *  - T-324: two edits, one in each of two words ("dany boys" for "danny
 *    buoys"), where neither word's edit is only a trailing "s" ("dannys buoy"
 *    is about Danny's buoy). Forms are 9+ letters and multi-word (`fuzzyForm`).
 */
function nearForm(window: readonly string[], form: string, exempt: ReadonlySet<string>): boolean {
  const words = form.split(' ');
  if (window.length !== words.length) return false;
  if (window.some((w, k) => w[0] !== words[k]![0])) return false;
  const joined = window.join(' ');
  if (joined === form || FUZZY_NEVER.has(joined)) return false;
  if (editLandsOnOrdinaryWord(window, words, exempt)) return false;
  if (oneEditOf(window, form)) return true;
  const changed = window.flatMap((w, k) => (w === words[k] ? [] : [k]));
  if (changed.length !== 2) return false;
  return changed.every((k) => {
    const w = window[k]!;
    const v = words[k]!;
    return withinOneEdit(w, v) && w !== `${v}s` && v !== `${w}s`;
  });
}

const SHORT_CUES: ReadonlySet<string> = new Set([
  'pub',
  'pubs',
  'bar',
  'bars',
  'irish',
  'pint',
  'pints',
  'tonight',
]);

/**
 * T-324 (SAFETY §2.7.1 E): a listed venue named by a short form ("Danny's",
 * "Danny B's", "D. Buoy's", "Dannys pub"; see `shortFormsOf`), which counts
 * only:
 *  - as a place marker's NAME field (`nameField`): the whole name is the short
 *    form, or the rest of the name has a cue ("Danny's" and "Danny B's" are
 *    held whatever kind the model gave; "Danny's Deli" is not), or
 *  - next to a venue cue in the same sentence: pub, bar, irish, pint, tonight
 *    ("danny's is the irish one", "dannys pub", "d. buoy's tonight").
 * Never a member's name alone: "Danny's coming too" goes. Where the short
 * form's first word is a member's name or alias (`memberNames`), "tonight"
 * and "irish" are not cues ("Danny's coming tonight", "danny's irish cousin
 * is visiting" go in a group with a Danny). r1 #4: a cue counts within 3
 * words of the form.
 */
export function shortVenueFormIn(
  text: string,
  opts: { readonly nameField?: boolean; readonly memberNames?: readonly string[] } = {},
): RestrictedVenue | undefined {
  const members = new Set(
    (opts.memberNames ?? []).flatMap((n) => venueFold(n).split(' ')).filter((w) => w.length > 0),
  );
  const isMember = (first: string): boolean =>
    members.has(first) || members.has(first.replace(/s$/, ''));
  // a sentence ends at . ! ? ; or a line break, never at an initial's dot ("D. Buoy's")
  const sentences =
    opts.nameField === true ? [text] : text.split(/(?<!(?:^|[^\p{L}])\p{L})[.!?;\n]+/u);
  for (const s of sentences) {
    // r2 #3: a snack bar, a root beer, a bar mitzvah or a pint of milk is no venue cue
    const cleaned = safety.blankBenignPhrases(s).replace(NOT_SHORT_CUES, ' ');
    const f = ` ${venueFold(s).replace(/^the /, '')} `;
    const cf = ` ${venueFold(cleaned).replace(/^the /, '')} `;
    if (f.trim().length === 0) continue;
    const words = cf.trim().split(' ');
    for (const c of allCompiled())
      for (const form of c.short) {
        if (!f.includes(` ${form} `)) continue;
        if (opts.nameField === true && f.trim() === form) return c.venue;
        const fw = form.split(' ');
        const first = fw[0]!;
        const cueOk = (w: string): boolean =>
          SHORT_CUES.has(w) && !((w === 'tonight' || w === 'irish') && isMember(first));
        for (let i = 0; i + fw.length <= words.length; i += 1) {
          if (!fw.every((w, k) => words[i + k] === w)) continue;
          const near = [
            ...words.slice(Math.max(0, i - SHORT_CUE_REACH), i),
            ...words.slice(i + fw.length, i + fw.length + SHORT_CUE_REACH),
          ];
          if (near.some(cueOk)) return c.venue;
        }
      }
  }
  return undefined;
}

/**
 * r2 #3: cue words that are not a venue here, blanked before the cue search
 * (with the core safe phrases): a bar or bat mitzvah, a pint of milk or ice
 * cream, a pint glass of milk, pint-sized.
 */
const NOT_SHORT_CUES =
  /\b(?:bar|bat)[ -]mitzvahs?\b|\bpints?(?: glass)? of (?:milk|ice cream)\b|\bpints?[ -]sized\b/giu;

/** r1 #4: how many words from a short form its cue may be. */
const SHORT_CUE_REACH = 3;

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
 * T-320 r1 #1: the word `venueFoldKeepingBreaks` puts wherever two words are
 * not joined by the strict name separator (a sentence, clause or line break,
 * an emoji, two separators): no excusing phrase can match across it.
 */
export const FOLD_BREAK = 'qqbrkqq';
const FOLD_BREAK_RE = new RegExp(`(?: ${FOLD_BREAK})+(?= |$)|^${FOLD_BREAK} ?`, 'g');

/** `text` folded with its breaks (`FOLD_BREAK`) taken out again, for a read that makes a hold. */
export function withoutFoldBreaks(folded: string): string {
  return folded.replace(FOLD_BREAK_RE, ' ').replace(/ {2,}/g, ' ').trim();
}

/**
 * `text` folded with each break written as a full stop: for a read whose own
 * excuses must not reach across a break (the core tagger's safe phrases:
 * "golf. club" is no golf club). A hold reads both this and
 * `withoutFoldBreaks` and holds on either.
 */
export function foldBreaksAsStops(folded: string): string {
  return folded.replace(FOLD_BREAK_RE, ' . ').replace(/ {2,}/g, ' ').trim();
}

/**
 * T-320 r1 #1: `venueFold(text)`, but with `FOLD_BREAK` between two words
 * that are not one name's words (`safety.nameSeparatorOk`; " & " also joins
 * a name's words: "Salt Bar & Grill"). For EXCUSING matches on folded text.
 */
export function venueFoldKeepingBreaks(text: string): string {
  const norm = safety.normalizeText(text);
  const out: string[] = [];
  let prevEnd = -1;
  let prevWord = '';
  for (const m of norm.matchAll(/[\p{L}\p{N}'`´]+/gu)) {
    const between = norm.slice(prevEnd, m.index);
    if (
      prevEnd >= 0 &&
      !safety.nameSeparatorOk(between, prevWord) &&
      !/^[ \t]*&[ \t]*$/u.test(between)
    )
      out.push(FOLD_BREAK);
    out.push(m[0]);
    prevWord = m[0];
    prevEnd = m.index + m[0].length;
  }
  return out
    .map((w) => (w === FOLD_BREAK ? w : venueFold(w)))
    .filter((w) => w.length > 0)
    .join(' ');
}

/**
 * SC-20 r2: `text` folded (`venueFoldKeepingBreaks`: r1 #1, never across a
 * sentence, clause or line break) with every benign place name blanked to a
 * space, whole words only. A name that is also a listed restricted venue is
 * never blanked. `names` (T-320 r1 #3): the trip's benign names
 * (`benignNamesFor`); without them, every country's bundled names, as SC-20
 * read a marker name with no trip at hand. The result keeps `FOLD_BREAK`
 * (for the excusing reads after it); `withoutFoldBreaks` before a hold read.
 */
export function blankBenignPlaceNames(text: string, names?: readonly string[]): string {
  let f = ` ${venueFoldKeepingBreaks(text)} `;
  const forms =
    names === undefined
      ? allBenignForms()
      : [
          ...new Set(
            names
              .map((o) => venueFold(o).replace(/^the /, ''))
              .filter((o) => o.length > 0)
              .flatMap((o) => [o, `the ${o}`]),
          ),
        ].sort((a, b) => b.length - a.length);
  for (const v of forms) {
    if (!f.includes(` ${v} `) || restrictedVenueIn(v) !== undefined) continue;
    f = f.split(` ${v} `).join('   ');
  }
  return f.replace(/\s+/g, ' ').trim();
}

// ---------- T-311: a follow-up with no place of its own (SAFETY §2.7.1 E) ----------

/** Words that refer back to the place just asked about ("how far is it", "get there"). */
const REFERRING =
  /\b(?:it|its|that place|that one|this one|this place|the place|that spot|the spot|that bar|the bar|that pub|the pub|there)\b/;
/** "there" and "it" that refer to nothing: "is there a pharmacy", "is it going to rain". */
const NOT_REFERRING: readonly RegExp[] = [
  /\b(?:is|are|was|were|isnt|arent|any|anything|anywhere|anyone|somewhere|something) there\b/g,
  /\bthere(?: is| are| s| was| were| isnt| arent| will be)\b/g,
  /\btheres\b/g,
  /\b(?:it|its|it s)(?: is| will| going to| gonna)?(?: be)? (?:rain|raining|rainy|sunny|windy|hot|cold|cloudy|stormy|nice out|warm)\b/g,
  /\bis it (?:ok|okay|possible|fine|alright|allowed) (?:if|to)\b/g,
  /\b(?:make|made|got|get|love|loved|thanks for|thank you for) it\b/g,
];
/** The origin of a "how far" follow-up: not a place of its own ("from the villa"). */
const FROM_HOME =
  /\bfrom (?:the |our |your |my )?(?:villa|villas|hotel|resort|house|condo|apartment|airport|room|rooms|here|pool|place|stay|airbnb)\b/g;
/**
 * The words a follow-up with no place of its own is made of: question words,
 * auxiliaries, pronouns, getting-there and timing words, a little politeness.
 */
const FOLLOW_UP_VOCAB: ReadonlySet<string> = new Set(
  (
    'trav hey hi ok okay so and or also too then again please pls thanks thank ' +
    'how far long much many what whats when where wheres which who why is are was were do does did ' +
    'can could should would will we us i you me our my the a an to of for it its there this that ' +
    'get go going walk walking walkable drive driving taxi cab cabs uber ride bus ferry boat take takes ' +
    'open opens opening close closes closing time times hours hour tonight today tomorrow now later ' +
    'near close away minutes mins min distance far by foot from in on at with ' +
    'good ok worth safe busy crowded nice fun expensive cheap cost costs price prices fee entry ' +
    'kids kid family book booking reservation reserve table need needed any still come coming ' +
    // T-314 item 3: "open late?", "what about tomorrow?", "cool, what time?"
    'join bring allowed let late about cool'
  ).split(' '),
);

/** Words that alone ask nothing ("thanks!", "ok cool"). */
const FOLLOW_UP_NOTHING: ReadonlySet<string> = new Set(
  'trav hey hi ok okay cool great nice thanks thank you ty so and'.split(' '),
);

/**
 * T-311 (SAFETY §2.7.1 E, item 3): a follow-up that names no place of its
 * own, so in the window after an ask held for naming a restricted venue it is
 * read as about that venue. On the folded text (`venueFold`), "@trav" and a
 * "from the villa" origin left out:
 *  - it refers back with it, its, there, that place, that one, the spot, the
 *    bar… ("how far is it", "and how do we get there", "what time does it
 *    open"), but not "is there a …", "there is", "is it going to rain", "is it
 *    ok if", "make it";
 *  - or every word is on a closed follow-up vocabulary (question words,
 *    getting-there and timing words, `memberNames`): "how far from the villa?",
 *    "opening hours?", "can lily come?".
 * A follow-up with any other word and no referring word names a place of its
 * own ("how far is aziza from the villa?") and is answered normally.
 */
export function followUpWithoutPlace(
  text: string,
  opts: { readonly memberNames?: readonly string[] } = {},
): boolean {
  return followUpKind(text, opts) !== undefined;
}

/**
 * T-314 item 3: words of a follow-up that presuppose the place just asked about (how far, how
 * to get there, when it opens, what it costs, who may come): "how far from the villa?",
 * "open late?", "cool, what time?", "can lily come?".
 */
const PRESUPPOSES_PLACE: ReadonlySet<string> = new Set(
  (
    'far walk walking walkable drive driving taxi cab cabs uber ride bus ferry boat take takes ' +
    'open opens opening close closes closing time times hours hour late near away minutes mins min ' +
    'distance foot cost costs price prices fee entry book booking reservation reserve table ' +
    'come coming join bring allowed safe busy crowded worth'
  ).split(' '),
);

/**
 * T-311 / T-314 item 3: how a follow-up with no place of its own reads (`followUpWithoutPlace`):
 *  - `refers`: it refers back (it, there, that place, the spot…) or presupposes a place (how
 *    far, getting there, opening times, cost, who may come): about the held venue whoever says
 *    it inside the window;
 *  - `vocab`: only on the closed follow-up vocabulary, presupposing nothing ("what should we do
 *    tomorrow?", "what about tomorrow?"): a follow-up only from the member whose ask was held;
 *  - undefined: not a follow-up (a place of its own, or only thanks and greetings).
 */
export function followUpKind(
  text: string,
  opts: { readonly memberNames?: readonly string[] } = {},
): 'refers' | 'vocab' | undefined {
  let f = ` ${venueFold(text).replace(/^@?trav\b/, '')} `;
  // a non-referring "it" or "there" is a word of its own ("is it going to rain" is about rain)
  for (const re of NOT_REFERRING) f = f.replace(re, ' notref ');
  if (REFERRING.test(f)) return 'refers';
  f = f.replace(FROM_HOME, ' ');
  const names = new Set(
    (opts.memberNames ?? []).flatMap((n) => venueFold(n).split(' ')).filter((w) => w.length > 0),
  );
  const words = f.split(' ').filter((w) => w.length > 0);
  // nothing to follow up: empty, or only thanks and greetings ("thanks!", "ok cool")
  if (words.every((w) => FOLLOW_UP_NOTHING.has(w))) return undefined;
  if (!words.every((w) => FOLLOW_UP_VOCAB.has(w) || names.has(w) || /^\d/.test(w)))
    return undefined;
  return words.some((w) => PRESUPPOSES_PLACE.has(w)) ? 'refers' : 'vocab';
}
