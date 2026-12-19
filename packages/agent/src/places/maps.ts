/**
 * T-237 (D-067): a place answer people can act on. When Trav names specific
 * places, each one goes out as its own message ending in a Google Maps link,
 * bare on its own last line (VOICE §3.8: one link per message), so iMessage
 * shows a tappable preview. Pure.
 *
 * - The model only marks places: a `[map: <name>, <street or area>]` marker
 *   starts each place's block (`parsePlaceAnswer`). It never writes the URL.
 * - Code builds the URL (`mapsLink`):
 *   `https://www.google.com/maps/search/<place, city>`, no query string, no
 *   fragment, from place text cut down to letters, digits, spaces, commas,
 *   apostrophes and hyphens (`sanitizePlaceText`), capped in length. An empty
 *   result gets no link.
 * - Each block's own text is cleaned of every model- or page-written link,
 *   handle, email and phone number (`cleanLinks`, no sources: nothing kept),
 *   clamped to the reply limits with room for the link, and only then is the
 *   code-built link added (`placeMessages`).
 * - No link for a place whose text names a member, a handle, a phone number
 *   or an email, that leaks private-thread wording, or that reads as
 *   nightlife or alcohol in a group with a minor or anyone not confirmed 18+.
 * - T-240 (SAFETY §2.7.1 E): in such a group the model also tags each
 *   place with a kind, `[map: <name>, <area>, <kind>]` (`placeKindOf`,
 *   `screenPlaceKinds`). Only a kind on `FAMILY_SAFE_KINDS` gets a link; a
 *   bar-type kind (`RESTRICTED_KINDS`, or one that reads as nightlife) drops
 *   the whole place; no kind, or one not on either list, fails closed: the
 *   text goes, no link. So an unlisted bar with an innocent line ("rooftop on
 *   the strip, sunset over the water") never gets a maps link.
 * - T-240 (§2.7.1 G): the wording check reads strong signals only (am hours,
 *   "open late", "late night", dj, dance floor, ...), after blanking daytime
 *   phrases ("late lunch", "dancing fountains", "midnight snack"); a bare
 *   "late", "midnight" or "dancing" no longer stops the split.
 * - SC-20 (§2.7.1 E): the kind is the model's word, so the NAME is read too.
 *   A venue on a bundled per-country list (`restrictedVenues.ts`) or the
 *   inventories, or a bar-shaped name (`nameShapeRestricted`), drops the
 *   place whatever kind it was given; when every place is dropped the
 *   opener goes too.
 * - No marker, no split: the caller sends the reply as ordinary text.
 */
import { countOpenerStale, isSubjectlessFragment, refersToDroppedPlaces } from './leftovers.js';
import type { Member } from '@trav/core';
import { safety } from '@trav/core';
import { loadAllTicketInventories } from '@trav/adapters';
import { stripInvisible } from '../untrusted.js';
import { cleanLinks, screenQueries } from '../websearch/screen.js';
import {
  blankBenignPlaceNames,
  foldBreaksAsStops,
  withoutFoldBreaks,
  droppedPlaceForms,
  mergeDroppedForms,
  namesAdultsOnlyStay,
  namesDroppedPlace,
  ownStayNames,
  shortVenueFormIn,
  type DroppedForms,
  type DroppedNameContext,
  restrictedVenueIn,
  venueFold,
  withoutBenignPlaces,
} from './restrictedVenues.js';

/** At most this many place messages per answer. */
export const MAX_PLACES = 3;
/** Sanitised place text longer than this is cut at a word. */
export const PLACE_TEXT_MAX = 80;
/** A built link longer than this is not sent (it would crowd out the place's own lines). */
export const MAPS_LINK_MAX = 160;
export const MAPS_SEARCH_BASE = 'https://www.google.com/maps/search/';
/** T-254: the directions link's base (`places/directions.ts` builds it). */
export const MAPS_DIRECTIONS_BASE = 'https://www.google.com/maps/dir/';

/**
 * `[map: Manteigaria, Rua do Loreto]` (or `[[map: …]]`) anywhere in a line.
 * The place text never spans a line or holds a bracket.
 */
const MARKER = /\[\[?[ \t]*map[ \t]*:[ \t]*([^[\]\n]{0,200}?)[ \t]*\]\]?/gi;
/** Any start of a marker, well-formed or not ("[map: Café [the old one]", one over 200 characters). */
const MARKER_START = /\[\[?[ \t]*map[ \t]*:/i;
/** What is left of a line once its marker is gone and nothing else was said. */
const EMPTY_LINE = /^[\s·•*\-–—:|,.]*$/u;

/** Tokens that are a link, a path, markup or code, whatever else they hold: dropped whole. */
const CODE_TOKEN = /[/\\=?&#%<>{}[\]()@:;|^~`$*+]|\.\p{L}{2,}|^\.+$/u;

function fold(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * The place text a link may carry: letters (accents too), digits, spaces,
 * commas, apostrophes and hyphens. Tags, URLs, paths, emails, handles and
 * anything code-shaped are dropped whole; every other character becomes a
 * space; the result is cut at a word to `PLACE_TEXT_MAX`. Empty when no
 * letter is left.
 */
export function sanitizePlaceText(raw: string): string {
  const pre = stripInvisible(raw.normalize('NFKC'))
    .replace(/<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
    .replace(/<[^>]*>?/g, ' ')
    .replace(/[‘’ʼ`´]/g, "'")
    .replace(/[‐‑‒–—]/g, '-');
  const tokens = pre
    .split(/\s+/)
    .map((tok) => {
      // the code check runs on the word without its surrounding punctuation;
      // a trailing comma (a list of name, street, area) is kept
      const core = tok.replace(/[.,;:!?)\]}"']+$/u, '').replace(/^[("'[{]+/u, '');
      if (core.length === 0) return tok.includes(',') ? ',' : '';
      if (CODE_TOKEN.test(core)) return '';
      return /,[^\p{L}\p{N}]*$/u.test(tok) ? `${core},` : core;
    })
    .filter((tok) => tok.length > 0);
  let t = tokens
    .join(' ')
    .replace(/,/g, ' , ')
    .replace(/[^\p{L}\p{M}0-9 ,'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s*,[\s,]*/g, ', ')
    .replace(/(?:^|\s)['-]+(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,'-]+|[\s,'-]+$/g, '');
  if (t.length > PLACE_TEXT_MAX) {
    const head = t.slice(0, PLACE_TEXT_MAX + 1);
    const cut = head.lastIndexOf(' ');
    t = (cut > 0 ? head.slice(0, cut) : head.slice(0, PLACE_TEXT_MAX)).replace(/[\s,'-]+$/g, '');
  }
  return /\p{L}/u.test(t) ? t : '';
}

/**
 * The Google Maps search link for a place, built by code only. The trip's
 * city goes last unless the place already names it. Undefined when the place
 * sanitises to nothing or the link would be too long.
 */
export function mapsLink(place: string, city?: string): string | undefined {
  const p = sanitizePlaceText(place);
  if (p.length === 0) return undefined;
  const c = city === undefined ? '' : sanitizePlaceText(city);
  const withCity = c.length > 0 && !` ${fold(p)} `.includes(` ${fold(c)} `) ? `${p}, ${c}` : p;
  const path = encodeURIComponent(withCity)
    .replace(/%20/g, '+')
    .replace(/%2C/gi, ',')
    .replace(/'/g, '%27');
  const url = `${MAPS_SEARCH_BASE}${path}`;
  if (url.length > MAPS_LINK_MAX) return undefined;
  // Belt and braces: the only shape that ever goes out.
  try {
    const u = new URL(url);
    if (
      u.protocol !== 'https:' ||
      u.hostname !== 'www.google.com' ||
      !u.pathname.startsWith('/maps/search/') ||
      u.pathname.length <= '/maps/search/'.length ||
      u.search !== '' ||
      u.hash !== '' ||
      u.username !== '' ||
      u.password !== '' ||
      u.port !== ''
    )
      return undefined;
  } catch {
    return undefined;
  }
  return url;
}

export interface PlaceBlock {
  /** The marker's place text, as the model wrote it. */
  readonly place: string;
  /** The block's own lines (the marker taken out). */
  readonly lines: readonly string[];
}

export interface PlaceAnswer {
  /** Lines before the first marker (an opener); they go out with the first place. */
  readonly intro: readonly string[];
  readonly blocks: readonly PlaceBlock[];
}

/**
 * Reads the model's place markers. Each marker starts a place: its line (with
 * the marker taken out) and the lines after it, up to the next marker, are
 * that place's text. Undefined when the reply has no marker.
 */
export function parsePlaceAnswer(text: string): PlaceAnswer | undefined {
  const intro: string[] = [];
  const blocks: { place: string; lines: string[] }[] = [];
  for (const raw of text.split('\n')) {
    let place: string | undefined;
    let count = 0;
    let at = -1;
    let end = -1;
    const rest = raw.replace(MARKER, (m: string, p: string, offset: number) => {
      place ??= p;
      count += 1;
      at = offset;
      end = offset + m.length;
      return ' ';
    });
    // a marker that did not parse (nested brackets, too long) means no split
    if (MARKER_START.test(rest)) return undefined;
    // two markers on a line, or one in the middle of a sentence (quoted from a
    // page, or written inline): no split, the reply goes out as plain text
    if (count > 1) return undefined;
    if (count === 1 && !EMPTY_LINE.test(raw.slice(0, at)) && !EMPTY_LINE.test(raw.slice(end)))
      return undefined;
    const line = EMPTY_LINE.test(rest) ? '' : rest.replace(/[ \t]{2,}/g, ' ').trim();
    if (place !== undefined) {
      blocks.push({ place, lines: line.length > 0 ? [line] : [] });
    } else if (line.length > 0 || raw.trim().length === 0) {
      (blocks.at(-1)?.lines ?? intro).push(line);
    }
  }
  if (blocks.length === 0) return undefined;
  return { intro, blocks };
}

/**
 * The reply with every bracketed place marker taken out (a turn that does not
 * split). A line that merely starts "map:" is left alone off a place turn: it
 * may be the model's own words.
 */
export function stripPlaceMarkers(text: string, restore?: RestoreName): string {
  if (!MARKER_START.test(text)) return text;
  return scrubMarkerRemnants(
    text
      .split('\n')
      .map((raw) => {
        const rest = replaceMarkersInLine(raw, restore);
        if (rest === raw) return raw;
        // what quoted the marker goes with it: empty quotes and brackets, a hanging colon
        const tidy = rest
          .replace(/"\s*"|“\s*”|'\s*'|‘\s*’|\(\s*\)/g, ' ')
          // a marker that became its name inside quotes: "Evil Place", not " Evil Place "
          .replace(/"[ \t]+([^"\n]*?)[ \t]*"|"[ \t]*([^"\n]*?)[ \t]+"/g, '"$1$2"')
          .replace(/([“(])[ \t]+/g, '$1')
          .replace(/[ \t]+([”)])/g, '$1')
          .replace(/[ \t]{2,}/g, ' ')
          .replace(/\s+([.,;:!?])/g, '$1')
          .replace(/[,;:]\s*$/, '')
          .trim();
        return EMPTY_LINE.test(tidy) ? undefined : tidy;
      })
      .filter((l): l is string => l !== undefined)
      .join('\n'),
    restore,
  );
}

/**
 * The last pass on any text that may go out: every marker, well-formed or
 * not, is taken out of its line (T-247). A marker that closes on its line
 * ("[map: Café [the old one], Gràcia]", nested brackets or over-long) is cut
 * through its closing bracket and the rest of the line stays; one that never
 * closes loses only its "[map:" opener. Mid-sentence, the marker becomes its
 * sanitised place name (`replaceMarkersInLine`).
 */
export function scrubMarkerRemnants(text: string, restore?: RestoreName): string {
  if (!MARKER_START.test(text)) return text;
  let out = text
    .split('\n')
    .map((l) =>
      replaceMarkersInLine(l, restore)
        .replace(/[ \t]{2,}/g, ' ')
        .trimEnd(),
    )
    .filter((l) => !EMPTY_LINE.test(l))
    .join('\n')
    .trim();
  // T-238 r2 flaw 6: taking markers out can leave brackets that spell a new
  // opener ("[[[[[map:map:map:[" → "[ map:["). Cut openers until none is left;
  // each pass makes the text shorter, so this ends.
  while (MARKER_START.test(out)) out = out.replace(MARKER_OPENER_ANY, ' ');
  return out.replace(/[ \t]{2,}/g, ' ').trim();
}

/** Every marker opener, for the last cut (`scrubMarkerRemnants`). */
const MARKER_OPENER_ANY = /\[\[?[ \t]*map[ \t]*:/gi;

/**
 * T-238 r2: the place text of every marker on a line that closes (for the
 * already-done drop on a reply that is not split).
 */
export function markerPlaces(line: string): string[] {
  return markerSpans(line)
    .map((s) => s.place)
    .filter((p): p is string => p !== undefined);
}

/** Sent when every place the model named is one the member said they already did (T-238 r2). */
export const ALL_PLACES_DONE_TEXT =
  "everything i had in mind, you've already done. want ideas a bit further out?";

/**
 * Whether a marker's sanitised place name may be put back into its line
 * (`name`, and the line's own words around it). Absent: always.
 */
export type RestoreName = (name: string, line: string) => boolean;

/**
 * The restore rule for a group: in an age-restricted group (family mode, a
 * minor, or an age not confirmed) a name that reads as nightlife or alcohol,
 * or sits in a line that does, is never put back (T-247: the outbound screen
 * does not know every venue name, so a bare "Razzmatazz" could pass it).
 */
export function placeNameRestore(
  ageRestricted: boolean,
  /** T-320: the group's own benign stay names (`ownBenignStays`). */
  ownPlaces: readonly string[] = [],
): RestoreName | undefined {
  return ageRestricted
    ? (name, line) => !readsAsNightOut(`${name}\n${line}`, { ownPlaces })
    : undefined;
}

/** A marker opener anywhere in a line ("[map:", "[[map:"), for the bracket scan. */
const MARKER_OPEN = /\[(\[?)[ \t]*map[ \t]*:/gi;

export interface MarkerSpan {
  readonly start: number;
  readonly end: number;
  /** The place text inside the brackets; undefined when the marker never closes. */
  readonly place: string | undefined;
}

/**
 * Every marker in a line, by bracket depth: a "[map:" opener runs to the
 * bracket that closes it (nested brackets counted), or, when nothing closes
 * it on the line, it is only its opener.
 */
export function markerSpans(line: string): MarkerSpan[] {
  const spans: MarkerSpan[] = [];
  MARKER_OPEN.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = MARKER_OPEN.exec(line)) !== null) {
    const start = m.index;
    const bodyStart = start + m[0].length;
    const double = (m[1] ?? '').length > 0;
    let depth = double ? 2 : 1;
    let closedAt = -1;
    /** For "[[map: x]": the first close that leaves one bracket open. */
    let halfClosedAt = -1;
    for (let i = bodyStart; i < line.length; i += 1) {
      const c = line[i];
      if (c === '[') depth += 1;
      else if (c === ']') {
        depth -= 1;
        if (depth === 1 && double && halfClosedAt < 0) halfClosedAt = i;
        if (depth === 0) {
          closedAt = i;
          break;
        }
      }
    }
    if (closedAt < 0 && halfClosedAt >= 0) closedAt = halfClosedAt;
    if (closedAt < 0) {
      spans.push({ start, end: bodyStart, place: undefined });
      MARKER_OPEN.lastIndex = bodyStart;
      continue;
    }
    const inner = line.slice(bodyStart, closedAt).replace(/\]+$/, '');
    // a "[[map: x]]" closes with both brackets
    const end = double && line[closedAt + 1] === ']' ? closedAt + 2 : closedAt + 1;
    spans.push({ start, end, place: inner });
    MARKER_OPEN.lastIndex = end;
  }
  return spans;
}

/** The name part of a marker's place text: before its first comma, sanitised. */
export function markerName(place: string): string {
  const name = place.split(',')[0] ?? '';
  return sanitizePlaceText(name.replace(/[[\]]/g, ' ')).replace(/,/g, '').trim();
}

/**
 * A line with every marker taken out (T-247). A marker with the model's own
 * words after it (mid-sentence, or opening the line) becomes its sanitised
 * place name, unless the line already names the place; at the end of its
 * line, or alone on it, it becomes a space (the model's own lines name the
 * place, as the prompt asks). Words after a malformed marker on the same
 * line are kept.
 */
export function replaceMarkersInLine(line: string, restore?: RestoreName): string {
  const spans = markerSpans(line);
  if (spans.length === 0) return line;
  let outside = '';
  let p = 0;
  for (const s of spans) {
    outside += `${line.slice(p, s.start)} `;
    p = s.end;
  }
  outside += line.slice(p);
  const lineWords = ` ${fold(outside)} `;
  let out = '';
  let at = 0;
  for (const s of spans) {
    const after = line.slice(s.end);
    let fill = ' ';
    // mid-sentence, or opening a line of the model's words that never names it
    if (s.place !== undefined && !EMPTY_LINE.test(after) && !EMPTY_LINE.test(outside)) {
      const name = markerName(s.place);
      if (
        name.length > 0 &&
        !lineWords.includes(` ${fold(name)} `) &&
        (restore === undefined || restore(name, outside))
      )
        fill = ` ${name} `;
    }
    out += line.slice(at, s.start) + fill;
    at = s.end;
  }
  out += line.slice(at);
  return out;
}

// ---------- age-restricted groups (T-237 r2, T-240 §2.7.1 G) ----------

/**
 * T-240 (SAFETY §2.7.1 G): the strong night-out signals the keyword tagger
 * does not read: clock hours from 1 to 6 am ("2am", "till 2", "until 01:30"),
 * late-night wording ("open late", "till late", "after midnight"), and club
 * words ("dj", "dance floor", "night out", "bottle service", "bouncer").
 * Weak words ("late", "midnight", "dance", "dancing", "after dark") are never
 * enough on their own.
 */
/**
 * A bare "till 3": a late hour or an afternoon one. It stops the split only
 * for a place whose kind is not on the family-safe allowlist (T-240 r2 #5:
 * "shay cafe: great pastries, open 7 till 3" is a breakfast place).
 */
const BARE_LATE_HOUR =
  /\b(?:till|until|til)\s+0?[1-6]\b(?!\s*(?:[:.]\d\d)?\s*(?:pm\b|p\.m|in the afternoon))/i;
const STRONG_NIGHT_WORDING =
  /\b0?[1-6](?:[:.]\d\d)?\s?a\.?m\b|\b(?:till|until|til|to)\s+0?[1-6](?:[:.h]\d\d|h)\b|\b0[1-6][:.]\d\d\b|\blate[- ]night\b|\bopen late\b|\b(?:till|until|til) late\b|\bstays? open late\b|\b(?:after|past) midnight\b|\bdjs?\b|\bdance ?floor\b|\bdance ?club\b|\bnight ?out\b|\bbottle service\b|\bcover charge\b|\bbouncers?\b|\bpre-?drinks?\b/i;
/** Everyday phrases with a weak word, blanked before the check (§2.7.1 G). */
/** "juice bar", "snack bar", "kids club": a bar or club word that is not one (T-240). */
const BENIGN_BAR_CLUB =
  /\b(?:juice|snack|salad|candy|granola|chocolate) bars?\b|\bkids'? clubs?\b|\bkid's clubs?\b/gi;

const DAYTIME_PHRASES =
  /\blate (?:breakfast|lunch|start|checkout|check-out)\b|\brunning late\b|\bdancing fountains?\b|\bdance (?:class|classes|lesson|lessons)\b|\bfolk dancing\b|\bmidnight snacks?\b/gi;
/** An ask for a night out: "tonight" with drinks, bar, club or party wording. */
const NIGHT_ASK =
  /\b(?:drinks?|drinking|club|clubs|clubbing|bars?|pubs?|party|partying|going out|go out|cocktails?|beers?|wine|shots|nightlife|dancing|rave)\b/i;

let restrictedVenues: readonly string[] | undefined;

/** Venue names the bundled ticket inventories mark as nightlife, alcohol or 18+ (folded). */
function restrictedVenueNames(): readonly string[] {
  if (restrictedVenues !== undefined) return restrictedVenues;
  const names = new Set<string>();
  try {
    for (const inv of loadAllTicketInventories()) {
      for (const e of inv.events) {
        const ev = e.event;
        const flagged =
          ev.category === 'nightlife' ||
          (ev.minimumAge ?? 0) >= 18 ||
          ev.contentFlags.some((f) =>
            ['nightlife', 'club', 'alcohol', '18+', '21+', 'late_night', 'gambling'].includes(f),
          );
        if (!flagged) continue;
        const n = fold(ev.venue.name.replace(/\(fictional\)/i, ''));
        if (n.length >= 4) names.add(n);
      }
    }
  } catch {
    // no inventory: the wording checks still apply
  }
  restrictedVenues = [...names];
  return restrictedVenues;
}

/**
 * Whether text reads as nightlife or alcohol for an age-restricted group,
 * from strong signals only (T-240, SAFETY §2.7.1 G): the shared keyword
 * tagger, the strong late-hours and club wording, or a venue the bundled
 * inventories mark nightlife, alcohol or 18+. "a late breakfast spot",
 * "late lunch by the water", "dancing fountains" and "open till midnight,
 * gelato" are not a night out.
 */
export function readsAsNightOut(
  text: string,
  opts: {
    /** A bare "till 3" counts (default); false for a place of a family-safe kind. */
    readonly bareLateHour?: boolean;
    /** T-320: the group's own benign stay names (`ownBenignStays`), blanked like the bundled resorts. */
    readonly ownPlaces?: readonly string[];
  } = {},
): boolean {
  // T-320: a resort on the benign list ("Grace Bay Club", "Ocean Club") or the group's own
  // stay is not a club; a bar or drink word next to it still reads
  const t = withoutBenignPlaces(text, {
    scope: 'reply',
    ...(opts.ownPlaces !== undefined ? { own: opts.ownPlaces } : {}),
  }).replace(DAYTIME_PHRASES, ' ');
  if (safety.isRestrictedContent(safety.detectContentTags(t))) return true;
  if (STRONG_NIGHT_WORDING.test(t)) return true;
  if (opts.bareLateHour !== false && BARE_LATE_HOUR.test(t)) return true;
  return namesNightlifeVenue(t);
}

/**
 * T-364: the strong night-out wording alone ("open late", "dj", "after
 * midnight", a 1–6 am hour) or a nightlife venue by name, without the core
 * tagger's restricted words: what tells a drink sentence ("rum punch at
 * sunset") from a night out.
 */
export function strongNightWording(text: string): boolean {
  const t = text.replace(DAYTIME_PHRASES, ' ');
  return STRONG_NIGHT_WORDING.test(t) || BARE_LATE_HOUR.test(t) || namesNightlifeVenue(t);
}

/**
 * T-278 r2 (review r1 #4): `text` names a venue the bundled inventories mark
 * nightlife, alcohol or 18+ ("razzmatazz is about 20 min by metro"), with or
 * without a place marker. Whole folded words only.
 * SC-20: or a venue on a bundled per-country restricted list
 * (`restrictedVenues.ts`: "danny buoys is a 10 minute walk"), whatever the
 * trip's country.
 */
export function namesNightlifeVenue(text: string): boolean {
  const f = ` ${fold(text)} `;
  if (restrictedVenueNames().some((v) => f.includes(` ${v} `))) return true;
  return restrictedVenueIn(text) !== undefined;
}

// ---------- SC-20: a place's name says what it is (SAFETY §2.7.1 E) ----------

/**
 * Everyday bars and clubs that are not one, blanked from a place NAME before
 * its shape is read: the T-240 and T-254 lists (juice, snack, salad bars;
 * coffee, espresso and raw bars; golf, yacht, boat, sailing, country, tennis
 * and kids' clubs) plus a sushi bar. A beach club is NOT blanked: on a
 * holiday island it is as often a day-drinking venue as a resort's pool
 * area, and a beach bar is a restricted kind (§2.7.1 E), so it holds.
 */
const NAME_BENIGN = /\bsushi bars?\b/gi;

/** Name words the core tagger does not have on their own ("Tiki Hut", "the swim-up"). */
const NAME_SHAPE_EXTRA =
  /\b(?:tiki|swim[- ]?up|ale ?house|tap ?house|tap ?room|gastro ?pubs?|brewing|distilling)\b/i;

/**
 * SC-20 (§2.7.1 E, layer 2): a place NAME shaped like a bar, whatever kind
 * the model wrote: a word the shared content tagger reads as nightlife, a
 * bar, alcohol, gambling or 18+ ("Sharkbite Bar & Grill", "The Rum Shack",
 * "Somewhere Cafe & Lounge", "Casablanca Casino", "Wine Bar 22", "Club
 * Sodax"), or "tiki", "swim-up", "alehouse", "taphouse", "gastropub",
 * "brewing", "distilling". The everyday bars and clubs above are blanked
 * first ("The Juice Bar", "Snack Bar at the pool", "Provo Golf Club", "the
 * kids club"); "bar & grill" stays held. Fails closed: an over-hold only
 * ever costs a link in an age-restricted group.
 */
export function nameShapeRestricted(
  name: string,
  /**
   * T-320 r1 #3: the trip's benign names (`benignNamesFor`); without them,
   * every country's bundled names (SC-20, a marker name with no trip at hand).
   */
  ownPlaces?: readonly string[],
): boolean {
  // SC-20 r2: a benign resort or restaurant name ("Grace Bay Club") stops counting first
  return shapeRestricted(blankBenignPlaceNames(name, ownPlaces));
}

/** T-311: the kind words a venue's name ends in ("Coco Bar", "the rum shack"). */
const ASK_KIND_WORDS: ReadonlySet<string> = new Set(
  'bar bars pub pubs lounge club nightclub tavern saloon cantina brewery taproom casino shack speakeasy'.split(
    ' ',
  ),
);
/** T-311: a word after a kind word that makes the pair an event or a thing ("casino night"). */
const ASK_KIND_NOT_VENUE_NEXT: ReadonlySet<string> = new Set(
  'night nights crawl crawls quiz quizzes mitzvah mitzvahs sandwich sandwiches trivia game games soda sodas'.split(
    ' ',
  ),
);
/**
 * T-311: words before a kind word that describe it rather than name it ("any
 * good bars", "the irish pub", "a beach bar near the villa"). A name needs one
 * word that is none of these.
 */
const ASK_GENERIC_WORDS: ReadonlySet<string> = new Set(
  (
    'a an the any some good best nice great cool fun quiet local nearby near is at to of for in on ' +
    'our your this that which what where how and or kid kids family friendly open late night ' +
    'sports wine cocktail cocktails rum tiki beach rooftop pool hotel resort swim up dive gay piano ' +
    'karaoke hookah shisha cigar irish english british reggae live music jazz little big new old ' +
    'fancy cheap busy popular lively decent top every one two the trav hey is are was do does can ' +
    'could should we us me i you it its about from by with go get try visit book far how'
  ).split(' '),
);

/**
 * T-311 (SAFETY §2.7.1 E, item 3): the restricted venues a member's ask
 * names, read on the ask with the trip's benign names blanked: a listed venue
 * (`restrictedVenueIn`, the bundled per-country lists) or a nightlife venue
 * from the ticket inventories, a listed venue's short form next to a venue
 * cue (`shortVenueFormIn`), or a name shaped like a bar: up to three words
 * before a kind word (bar, pub, lounge, club, tavern, casino, rum shack…) of
 * which at least one is not a describing word, and which the name-shape read
 * holds ("is coco bar any good?" → "coco bar"). A definite generic venue
 * ("the rum shack", "that irish pub") is named with no name. `named` is true
 * when any of these is; `names` are the names found (what the loop
 * remembers, at most 200 characters each).
 */
export function askVenueNames(
  ask: string,
  opts: { readonly ownPlaces?: readonly string[]; readonly memberNames?: readonly string[] } = {},
): { readonly named: boolean; readonly names: readonly string[] } {
  const own = opts.ownPlaces ?? [];
  const blanked = withoutBenignPlaces(ask, { own });
  const names: string[] = [];
  let named = false;
  const listed = restrictedVenueIn(blanked);
  if (listed !== undefined) {
    named = true;
    names.push(listed.name);
  }
  const short = shortVenueFormIn(blanked, { memberNames: opts.memberNames ?? [] });
  if (short !== undefined) {
    named = true;
    if (!names.includes(short.name)) names.push(short.name);
  }
  const f = ` ${fold(blanked)} `;
  for (const v of restrictedVenueNames())
    if (f.includes(` ${v} `)) {
      named = true;
      if (!names.some((n) => fold(n) === v)) names.push(v);
    }
  const words = venueFold(blanked).split(' ');
  words.forEach((w, k) => {
    if (!ASK_KIND_WORDS.has(w) || k === 0) return;
    // "casino night", "bar crawl", "pub quiz", "club sandwich": an event or a thing, not a venue
    if (ASK_KIND_NOT_VENUE_NEXT.has(words[k + 1] ?? '')) return;
    const lead: string[] = [];
    for (let j = k - 1; j >= 0 && lead.length < 3; j -= 1) {
      const x = words[j]!;
      if (x === 'the' || x === 'that' || x === 'this' || x === 'a' || x === 'an') break;
      if (ASK_GENERIC_WORDS.has(x) && lead.every((y) => ASK_GENERIC_WORDS.has(y))) {
        // a describing word right before the kind ("irish pub"): read on, it may still be named
        lead.unshift(x);
        continue;
      }
      if (ASK_GENERIC_WORDS.has(x)) break;
      lead.unshift(x);
    }
    const phrase = [...lead, w].join(' ');
    if (!nameShapeRestricted(phrase, own)) return;
    const before = words[k - lead.length - 1] ?? '';
    const definite = before === 'the' || before === 'that' || before === 'this';
    const nameWords = lead.filter((x) => !ASK_GENERIC_WORDS.has(x));
    if (nameWords.length > 0) {
      // the name runs from its first naming word ("coco bar", not "is coco bar")
      const from = lead.findIndex((x) => !ASK_GENERIC_WORDS.has(x));
      const name = [...lead.slice(from), w].join(' ').slice(0, 200);
      named = true;
      if (!names.includes(name)) names.push(name);
    } else if (definite) named = true;
  });
  return { named, names };
}

/**
 * T-320 (SAFETY §2.7.1 E): the group's own lodging names (the trip's stays,
 * lodging bookings and activities marked as lodging) that count as benign
 * place names (`restrictedVenues.ts` `ownStayNames`): two or more words, not
 * a listed venue or an adults-only stay, every "club" forgiven only at the
 * end or start of a stay name and never beside a word that makes a
 * restricted phrase with it, nothing else bar-like ("Sunset Beach Club" yes;
 * "Strip Club Villa", "Club 18+ Resort", "Rum Bar Hotel", "Beach Club" no).
 * When unsure, not benign. `phraseFold` forms.
 */
export function ownBenignStays(names: readonly string[]): string[] {
  return ownStayNames(
    names,
    // the ask reads too: "party", "drinks", "lounge", "tiki" beside the stay's name
    (f) => f.length > 0 && (shapeRestricted(f) || askBlocksLinks(f) || namesNightlifeVenue(f)),
  );
}

function shapeRestricted(folded: string): boolean {
  // the excuses read the folded name with its breaks (T-320 r1 #1: "golf. club" is no golf
  // club); the tagger reads it without them
  const excused = folded
    .replace(BENIGN_ASK_PHRASES, ' ')
    .replace(BENIGN_BAR_CLUB, ' ')
    .replace(NAME_BENIGN, ' ');
  const t = withoutFoldBreaks(excused);
  if (safety.isRestrictedContent(safety.detectContentTags(t))) return true;
  // the core tagger's own safe phrases never across a break either
  if (safety.isRestrictedContent(safety.detectContentTags(foldBreaksAsStops(excused)))) return true;
  return NAME_SHAPE_EXTRA.test(t);
}

/**
 * SC-20 r2 (review flaw 1): "bar" next to a food word in a name: "… Bar &
 * Grill", "… Bar and Restaurant", "… Restaurant & Bar", "… Grill & Bar", "…
 * Conch Bar". Read on folded text ("&" is gone). Not after a drink or night
 * word ("Sports Bar & Grill", "Rum Bar & Grill", "Tiki Bar & Grill", "Beach
 * Bar & Grill" stay bars).
 */
const FOOD_BAR =
  /\bbar (?:and )?(?:island )?(?:grill|restaurant|kitchen|bistro|eatery)\b|\b(?:restaurant|grill|kitchen|bistro|cafe|eatery) (?:and )?bar\b|\bconch bar\b/g;
const DRINK_BAR =
  /\b(?:sports|wine|rum|cocktail|tiki|beach|swim up|piano|karaoke|hookah|shisha|cigar|cave|lobby|pink|ice|beer|whisk(?:e)?y|gin|tequila|champagne|vodka|martini|cantina|pool|party|late night|after dark|reggae|dance|disco) bar\b/;
/**
 * T-310: a name opening with one of the research's table 1 bars that are
 * held only in their longer forms ("Blu Bar & Grill", "Cielo Bar & Grill",
 * "HangTime Bar & Grill"): never a food bar, whatever follows.
 */
const TABLE_1_FIRST =
  /^(?:the )?(?:blu|cielo|casablanca|stingrays|sting rays|hangtime|hang time|infiniti|bamboos|bambooz)\b/;

/**
 * SC-20 r2: a restaurant that has a bar ("Salt Bar & Grill", "Las Brisas
 * Restaurant & Bar", "19 Bar and Restaurant"), on no restricted list: with
 * its bar-and-food phrase taken out, nothing else in the name reads as a bar.
 * Marked with a restaurant-like kind, such a place keeps its text and gets
 * no link, as before SC-20 (`placeKindOf` returns `unknown`). A bare "X
 * Bar", "X Pub", "X Lounge" or "X Sports Bar" is not one.
 */
export function foodBarName(
  name: string,
  /** T-320 r1 #3: the trip's benign names (as `nameShapeRestricted`). */
  ownPlaces?: readonly string[],
): boolean {
  const f = blankBenignPlaceNames(name, ownPlaces);
  // the food-bar phrase is an excuse: read with the breaks (r1 #1); the drink words without
  const whole = withoutFoldBreaks(f);
  FOOD_BAR.lastIndex = 0;
  if (!FOOD_BAR.test(f) || DRINK_BAR.test(whole) || TABLE_1_FIRST.test(whole)) return false;
  if (namesNightlifeVenue(name)) return false;
  return !shapeRestricted(f.replace(FOOD_BAR, ' '));
}

/** Kinds a food-bar name may carry and still keep its text (`foodBarName`). */
const RESTAURANT_LIKE_KINDS: ReadonlySet<string> = new Set(['restaurant', 'cafe', 'bakery']);

/**
 * SC-20: a place name that is a restricted venue in an age-restricted group:
 * a nightlife venue from the bundled inventories or the per-country lists
 * (`namesNightlifeVenue`), or a bar-shaped name (`nameShapeRestricted`).
 */
export function restrictedPlaceName(
  name: string,
  /** T-320: the trip's benign names (`benignNamesFor`; as `nameShapeRestricted`). */
  ownPlaces?: readonly string[],
): boolean {
  return (
    namesNightlifeVenue(name) ||
    nameShapeRestricted(name, ownPlaces) ||
    // T-324: a listed venue's short form as the whole name ("Danny's", "Danny B's", "D. Buoy's")
    shortVenueFormIn(name.split(',')[0] ?? '', { nameField: true }) !== undefined
  );
}

/**
 * SC-20: the one check a family-mode ride, directions or city-rides answer
 * (T-253, T-254, and T-274's city rides when it lands) calls on a
 * destination or origin before naming it, quoting a fare to it or linking
 * it: true when the place is a restricted venue by name or shape
 * (`restrictedPlaceName`) or reads as a night out (`readsAsNightOut`). A
 * caller that gets true says nothing about the place: the turn goes on to
 * the model turn, whose drafts are held and answered with the family answer.
 */
export function familyBlockedDestination(
  place: string,
  /**
   * T-320: the trip's benign names (`benignNamesFor`: the bundled names for
   * its country and the group's own stays). Without them, SC-20's reading:
   * every country's bundled names, blanked as a marker name is.
   */
  ownPlaces?: readonly string[],
): boolean {
  // SC-20 r2 / T-320: a benign resort name ("a taxi to the ocean club") or the group's own
  // stay is not a bar destination; "the ocean club bar" still is
  if (restrictedPlaceName(place, ownPlaces)) return true;
  if (ownPlaces !== undefined)
    return readsAsNightOut(withoutBenignPlaces(place, { own: ownPlaces }), { ownPlaces });
  const blanked = blankBenignPlaceNames(place);
  return readsAsNightOut(withoutFoldBreaks(blanked)) || readsAsNightOut(foldBreaksAsStops(blanked));
}

// ---------- place kinds in age-restricted groups (T-240, SAFETY §2.7.1 E) ----------

/**
 * The kinds of place that may get a code-built link in an age-restricted
 * group (§2.7.1 E): the positive condition for a link. Folded, singular.
 */
export const FAMILY_SAFE_KINDS: readonly string[] = [
  'cafe',
  'bakery',
  'restaurant',
  'ice cream',
  'market',
  'shop',
  'beach',
  'park',
  'garden',
  'viewpoint',
  'museum',
  'gallery',
  'landmark',
  'church',
  'zoo',
  'aquarium',
  'tour',
  'boat trip',
  'snorkel',
  'dive',
  'water sports',
  'activity',
  // T-292 (SAFETY §2.7.1 E): the essentials a family on a trip needs a link
  // to (T-271's nearest-place words, a grocery run, the hotel, the airport)
  'hospital',
  'emergency room',
  'clinic',
  'medical clinic',
  'medical centre',
  'medical center',
  'urgent care',
  'doctor',
  'pharmacy',
  'chemist',
  'drugstore',
  'drug store',
  'supermarket',
  'grocery',
  'grocery store',
  'police station',
  'hotel',
  'airport',
];

/** Kinds that drop the whole place block in an age-restricted group (§2.7.1 E). */
export const RESTRICTED_KINDS: readonly string[] = [
  'bar',
  'pub',
  'lounge',
  'club',
  'beach bar',
  'rum shack',
  'brewery',
  'winery',
  'distillery',
  'casino',
];

const SAFE_KIND_SET: ReadonlySet<string> = new Set(FAMILY_SAFE_KINDS);

/**
 * T-292 r2 (SAFETY §2.7.1 E): family-safe kinds that can still be an
 * adults-only stay or a drinks deal. In an age-restricted group a place of
 * one of these kinds gets no link when its name or its own lines say
 * `STAY_DENY`.
 */
const STAY_KINDS: ReadonlySet<string> = new Set(['hotel', 'airport']);
/** Couples or adults only, an age marker, a bar or drinks deal, a casino's slots, shisha. */
const STAY_DENY =
  /\bcouples?[- ]only\b|\badults?[- ]only\b|(?<!\d)(?:18|21) ?\+|\bswim[- ]up bars?\b|\bunlimited (?:drinks|alcohol|booze|cocktails|beer|wine)\b|\bfree (?:drinks|alcohol|cocktails|beer|wine)\b|\bopen bars?\b|\bslots\b|\bslot machines?\b|\bshisha\b|\bhookahs?\b/i;
/** A restricted kind word anywhere in the kind ("rooftop bar", "cocktail lounge", "beach club"). */
const RESTRICTED_KIND_WORD =
  /\b(?:bars?|pubs?|lounges?|clubs?|nightclubs?|shacks?|brewer(?:y|ies)|winer(?:y|ies)|distiller(?:y|ies)|casinos?|taverns?|speakeas(?:y|ies)|taprooms?|saloons?|cantinas?|discos?)\b/;

/** A kind as written, folded: lowercase, no accents, single spaces, singular. */
function foldKind(raw: string): string {
  const k = fold(raw);
  if (SAFE_KIND_SET.has(k)) return k;
  const singular = k.replace(/ies$/, 'y').replace(/(?<!s)s$/, '');
  return singular;
}

export type PlaceKindVerdict = 'safe' | 'restricted' | 'unknown';

/**
 * The kind a marker carries (`[map: name, area, kind]`, its last part) and
 * what it means in an age-restricted group: `safe` (on the allowlist; the
 * link query is the place without its kind), `restricted` (bar, pub, lounge,
 * club, …, or a kind that reads as a night out: the place is dropped), or
 * `unknown` (no kind, or one on neither list: text, no link). Fails closed.
 */
export function placeKindOf(
  place: string,
  /** T-320: the trip's benign names (`benignNamesFor`; as `nameShapeRestricted`). */
  ownPlaces?: readonly string[],
): {
  readonly place: string;
  readonly verdict: PlaceKindVerdict;
} {
  const parts = place.split(',').map((p) => p.trim());
  // SC-20 (layers 1 and 2): a listed venue anywhere in the marker, or a
  // bar-shaped name, is restricted whatever kind the model wrote
  const name = parts[0] ?? '';
  if (parts.length < 2) {
    // no kind: only a place that reads as restricted on its own is dropped
    return {
      place,
      verdict:
        readsAsNightOut(place, ownPlaces !== undefined ? { ownPlaces } : {}) ||
        restrictedPlaceName(name, ownPlaces)
          ? 'restricted'
          : 'unknown',
    };
  }
  const raw = parts.at(-1) ?? '';
  const kind = foldKind(raw);
  const cleaned = safety.normalizeText(raw).replace(BENIGN_BAR_CLUB, ' ');
  // SC-20 r2: a restaurant with a bar in its name ("Salt Bar & Grill"), on no list and
  // marked restaurant-like: its text goes, no link (as before SC-20)
  const foodBar = RESTAURANT_LIKE_KINDS.has(kind) && foodBarName(name, ownPlaces);
  if (
    namesNightlifeVenue(parts.slice(0, -1).join(', ')) ||
    // T-324: the name field is a listed venue's short form ("Danny's", "D. Buoy's"); a
    // restaurant-like kind does not excuse it
    shortVenueFormIn(name, { nameField: true }) !== undefined ||
    (nameShapeRestricted(name, ownPlaces) && !foodBar) ||
    RESTRICTED_KINDS.includes(kind) ||
    RESTRICTED_KIND_WORD.test(cleaned.toLowerCase()) ||
    readsAsNightOut(raw, ownPlaces !== undefined ? { ownPlaces } : {})
  )
    return { place: parts.slice(0, -1).join(', '), verdict: 'restricted' };
  if (foodBar) return { place: parts.slice(0, -1).join(', '), verdict: 'unknown' };
  if (SAFE_KIND_SET.has(kind)) return { place: parts.slice(0, -1).join(', '), verdict: 'safe' };
  return { place, verdict: 'unknown' };
}

/**
 * T-240 (§2.7.1 E): an age-restricted group's place answer, read by kind
 * before anything else. A place whose marker carries a restricted kind is
 * dropped whole (its marker line and every line of its block: no text, no
 * link); every other marker loses its kind, and only a place whose kind is
 * on the family-safe allowlist may get a link (`linkable`). A marker with no
 * kind, or one on neither list, keeps its text and gets no link.
 *
 * SC-25: the dropped places are returned (`droppedPlaces`), and any line
 * left outside their blocks (the opener, a line between or after blocks)
 * that names one by `droppedPlaceForms` is removed too; a kept marker line
 * keeps only its markers, and a kept place whose own name names a dropped
 * one is dropped with its block. Prose that names no dropped place still
 * goes (T-294).
 */
export function screenPlaceKinds(
  text: string,
  /**
   * SC-25: what a dropped place's name forms are read against (member names, areas, lodging).
   * T-320: `ownPlaces`, the group's own benign stay names (`ownBenignStays`).
   */
  opts: DroppedNameContext & { readonly ownPlaces?: readonly string[] } = {},
): {
  readonly text: string;
  readonly linkable: (place: string) => boolean;
  readonly dropped: number;
  /**
   * SC-20: the marker's place text as the model wrote it, kind included
   * ("Aziza, Grace Bay, restaurant"), for a kept place: the meaning
   * check reads it with the place's message (the kind is gone from the text).
   */
  readonly original: (place: string) => string | undefined;
  /**
   * SC-25: each place dropped for its kind or name, as the model wrote its
   * marker ("Cielo, Grace Bay, bar"), in reply order, once each.
   */
  readonly droppedPlaces: readonly string[];
  /** SC-25: lines outside a dropped block that named a dropped place and were removed. */
  readonly proseRemoved: number;
} {
  const safe = new Set<string>();
  const originals = new Map<string, string>();
  /** T-292 r2: a hotel or airport whose name or lines read as adults-only or a drinks deal. */
  const denied = new Set<string>();
  /** The current block's hotels and airports, and its lines so far. */
  let stays: string[] = [];
  let blockText = '';
  const closeBlock = (): void => {
    // SC-27: an adults-only resort on the bundled list ("Turkoise") reads like the words
    for (const key of stays)
      if (STAY_DENY.test(blockText) || namesAdultsOnlyStay(blockText)) denied.add(key);
    stays = [];
    blockText = '';
  };
  /** Kept lines: whether each is a (kept) marker line, and its block (-1: before any marker). */
  const out: { line: string; marker: boolean; block: number }[] = [];
  let block = -1;
  let dropping = false;
  let dropped = 0;
  const droppedPlaces: string[] = [];
  for (const line of text.split('\n')) {
    const spans = markerSpans(line);
    if (spans.length === 0) {
      if (!dropping) {
        out.push({ line, marker: false, block });
        blockText += `\n${line}`;
      }
      continue;
    }
    // a marker line starts a new block
    closeBlock();
    const read = spans.map((s) =>
      s.place === undefined ? undefined : placeKindOf(s.place, opts.ownPlaces),
    );
    if (read.some((v) => v?.verdict === 'restricted')) {
      dropping = true;
      dropped += 1;
      // SC-25: only the restricted places are named as dropped (a safe one on the same line
      // goes with the line, but its name is not held elsewhere)
      spans.forEach((s, i) => {
        const p = s.place?.trim();
        if (read[i]?.verdict === 'restricted' && p !== undefined && p.length > 0)
          if (!droppedPlaces.includes(p)) droppedPlaces.push(p);
      });
      continue;
    }
    dropping = false;
    block += 1;
    let rewritten = line;
    for (let i = spans.length - 1; i >= 0; i -= 1) {
      const s = spans[i]!;
      const v = read[i];
      if (v === undefined) continue;
      if (v.verdict === 'safe') {
        const key = fold(sanitizePlaceText(v.place));
        safe.add(key);
        if (STAY_KINDS.has(foldKind(s.place?.split(',').at(-1) ?? ''))) stays.push(key);
      }
      if (s.place !== undefined) originals.set(fold(sanitizePlaceText(v.place)), s.place.trim());
      rewritten = `${rewritten.slice(0, s.start)}[map: ${v.place.replace(/[[\]]/g, ' ')}]${rewritten.slice(s.end)}`;
    }
    out.push({ line: rewritten, marker: true, block });
    blockText = line;
  }
  closeBlock();
  // SC-25 (§2.7.1 E): a kept line that names a dropped place goes too, wherever it is (the
  // opener, between or after the blocks). A kept place whose own name names a dropped one is
  // dropped with its block (fails closed). A kept marker line keeps only its markers.
  // r2: the reply's kept places' first words never stand for a dropped place
  const keptNames = out
    .filter((e) => e.marker)
    .flatMap((e) => markerSpans(e.line).map((s) => markerName(s.place ?? '')))
    .filter((n) => n.length > 0);
  const forms = {
    ...droppedNameForms(droppedPlaces, {
      ...opts,
      kept: [...(opts.kept ?? []), ...keptNames],
    }),
    // r3: a capitalised word in the reply's own markers may still take the one-edit match
    markerWords: [...droppedPlaces.map((p) => markerName(p) || p), ...keptNames]
      .flatMap((n) => venueFold(n).split(' '))
      .filter((w) => w.length > 0),
  };
  let proseRemoved = 0;
  let kept = out;
  if (droppedPlaces.length > 0) {
    const dropBlocks = new Set<number>();
    for (const e of out)
      if (
        e.marker &&
        markerSpans(e.line).some(
          (s) => s.place !== undefined && namesDroppedPlace(s.place.split(',')[0] ?? '', forms),
        )
      )
        dropBlocks.add(e.block);
    dropped += dropBlocks.size;
    kept = [];
    for (const e of out) {
      if (e.block >= 0 && dropBlocks.has(e.block)) continue;
      if (!e.marker) {
        if (namesDroppedPlace(e.line, forms)) proseRemoved += 1;
        else kept.push(e);
        continue;
      }
      const spans = markerSpans(e.line);
      let outside = '';
      let at = 0;
      for (const s of spans) {
        outside += ` ${e.line.slice(at, s.start)}`;
        at = s.end;
      }
      outside += ` ${e.line.slice(at)}`;
      if (!namesDroppedPlace(outside, forms)) {
        kept.push(e);
        continue;
      }
      proseRemoved += 1;
      kept.push({ ...e, line: spans.map((s) => e.line.slice(s.start, s.end)).join(' ') });
    }
  }
  // T-365 (§2.7.1 E): after a drop, a line before the first place that counts places the
  // reply no longer has ("two good ones:" over one place) goes, never re-said; with no place
  // kept at all, a line with no subject of its own ("about 5 min by car") goes with it
  if (dropped > 0) {
    const keptMarkers = kept
      .filter((e) => e.marker)
      .reduce((n, e) => n + markerSpans(e.line).length, 0);
    kept = kept.filter(
      (e) =>
        e.marker ||
        e.block >= 0 ||
        !(
          countOpenerStale(e.line, keptMarkers) ||
          (keptMarkers === 0 && isSubjectlessFragment(e.line))
        ),
    );
    // T-381: a prose line outside every kept place's block (before the first place) that stands
    // for the reply's places together or by pronoun ("both are lively tonight", "they fill up
    // after 9") with no kept place of its own goes with the dropped places; an opener left alone
    // then gets the fallback (`openerOnly`). SC-51 r1: never inside a kept place's own block
    // ("both the fish and the conch are great" stays with its place and link).
    const keptForms = kept
      .filter((e) => e.marker)
      .flatMap((e) => markerSpans(e.line).map((sp) => venueFold(markerName(sp.place ?? ''))))
      .filter((n) => n.length > 0);
    const namesKept = (l: string): boolean => {
      const f = ` ${venueFold(l)} `;
      return keptForms.some((n) => f.includes(` ${n} `));
    };
    kept = kept.filter(
      (e) => e.marker || e.block >= 0 || !refersToDroppedPlaces(e.line, namesKept),
    );
  }
  return {
    // Merge of SC-20 with T-294: prose left after a dropped place still goes ("about 15 min by
    // taxi."); an opener left alone never does (the loop's `openerOnly` check sends the fallback).
    // SC-25: unless it names a dropped place.
    text: kept.map((e) => e.line).join('\n'),
    linkable: (place) => {
      const key = fold(sanitizePlaceText(place));
      return safe.has(key) && !denied.has(key);
    },
    dropped,
    original: (place) => originals.get(fold(sanitizePlaceText(place))),
    droppedPlaces,
    proseRemoved,
  };
}

/**
 * SC-25: the forms by which text names any of `places` (markers' place text as
 * written, "Cielo, Grace Bay, bar"): `droppedPlaceForms` of each name part,
 * read with that marker's own area parts as areas too.
 */
export function droppedNameForms(
  places: readonly string[],
  ctx: DroppedNameContext = {},
): DroppedForms {
  return mergeDroppedForms(
    places.map((p) => {
      const parts = p.split(',').map((x) => x.trim());
      return droppedPlaceForms(markerName(p) || (parts[0] ?? ''), {
        ...ctx,
        areas: [...(ctx.areas ?? []), ...parts.slice(1)],
      });
    }),
  );
}

/**
 * The member's ask is for a night out (restricted words, or "tonight" with
 * drinks/club/bar words). T-240 (§2.7.1 G): read after the same daytime
 * phrases as `readsAsNightOut` are blanked ("late lunch", "dancing
 * fountains"), and "juice bar" / "kids club" are not a bar or a club.
 */
export function askIsNightOut(
  ask: string,
  /** T-320: the group's own benign stay names (`ownBenignStays`). */
  ownPlaces: readonly string[] = [],
): boolean {
  // T-320: a benign place name ("how far is grace bay club?") is not a club ask
  const t = withoutBenignPlaces(ask, { own: ownPlaces })
    .replace(DAYTIME_PHRASES, ' ')
    .replace(BENIGN_BAR_CLUB, ' ');
  if (safety.isRestrictedContent(safety.detectContentTags(t))) return true;
  return /\btonight\b/i.test(t) && NIGHT_ASK.test(t);
}

/**
 * T-254 r2 #2: in an age-restricted group, an ask after which no reply is
 * split or linked: a night-out ask (`askIsNightOut`), one that reads as a
 * night out by the reply's strong signals or names a nightlife venue from the
 * bundled inventories (`readsAsNightOut`: "how do we get to razzmatazz?"), or
 * one that names drinks, a bar, a club or a party at all, tonight or not
 * ("how do we get to the sunset drinks cruise?"). Fails closed: the text
 * still goes as one message and the screen judges it.
 */
export function askBlocksLinks(
  ask: string,
  /** T-320: the group's own benign stay names (`ownBenignStays`). */
  ownPlaces: readonly string[] = [],
): boolean {
  // T-254 r3 #3: everyday clubs, bars and parties that are not a night out
  // T-320: nor a benign place name ("how do we get to ocean club?")
  const t = withoutBenignPlaces(ask, { own: ownPlaces }).replace(BENIGN_ASK_PHRASES, ' ');
  if (askIsNightOut(t) || readsAsNightOut(t)) return true;
  const u = t.replace(DAYTIME_PHRASES, ' ').replace(BENIGN_BAR_CLUB, ' ');
  // SC-20: a name the ask gives that is bar-shaped by the extra name words ("the tiki hut")
  return NIGHT_ASK.test(u) || ASK_ONLY_DRINK.test(u) || NAME_SHAPE_EXTRA.test(u);
}

/**
 * T-254 r3 #3 (SAFETY §2.7.1 A): the ask-only drink and night words the
 * tagger lacks: "a drink", "nightcap", "a pint", "glass of", "cocktail
 * hour", "lounge", "tasting", "go out" / "going out".
 */
const ASK_ONLY_DRINK =
  /\b(?:a drink|nightcaps?|pints?|glass(?:es)? of|cocktail hour|lounges?|tastings?|go out|going out)\b/i;

/**
 * T-254 r3 #3: blanked before `askBlocksLinks` reads an ask: golf, yacht,
 * boat, country and tennis clubs, a coffee or raw bar, a birthday party, a
 * kids' or a pool party for kids. A beach club stays blocked (a beach bar is
 * a restricted kind, SAFETY §2.7.1 E).
 */
const BENIGN_ASK_PHRASES =
  /\b(?:golf|yacht|boat|sailing|country|tennis) clubs?\b|\b(?:coffee|espresso|raw) bars?\b|\bbirthday part(?:y|ies)\b|\bkids'? part(?:y|ies)\b|\bkid's part(?:y|ies)\b|\bpool part(?:y|ies) for (?:the )?kids\b/gi;

/**
 * The first `maxLines` lines, under `maxChars`, cut at a sentence when one is
 * in reach (the same cut as the loop's `clampReply`).
 */
export function clampLines(text: string, maxLines: number, maxChars: number): string {
  const lines = text
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);
  const out = lines.slice(0, Math.max(0, maxLines)).join('\n').trim();
  if (out.length <= maxChars) return out;
  if (maxChars <= 0) return '';
  const head = out.slice(0, maxChars);
  const sentence = Math.max(
    head.lastIndexOf('. '),
    head.lastIndexOf('! '),
    head.lastIndexOf('? '),
    head.lastIndexOf('\n'),
  );
  if (sentence >= maxChars / 2) return head.slice(0, sentence + 1).trim();
  const space = head.lastIndexOf(' ');
  return (space > 0 ? head.slice(0, space) : head).trim();
}

export interface PlaceMessageOptions {
  /** The trip's city, added to each link unless the place names it. */
  readonly city?: string;
  /** Per message (VOICE §3.1): 4 lines, 279 characters, the link line included. */
  readonly maxLines: number;
  readonly maxChars: number;
  /** The group's members: a place naming one (or a handle, phone or email) gets no link. */
  readonly members: readonly Member[];
  /**
   * The group has a minor or anyone not confirmed 18+ (family mode or ages
   * unconfirmed): a place that reads as nightlife or alcohol gets no link.
   */
  readonly ageRestricted: boolean;
  /** True when the text carries a member's private-thread wording: no link. */
  readonly privateLeak?: (text: string) => boolean;
  /** A last line for the last message, before its link ("couldn't check live …"). */
  readonly note?: string;
  /** The member's ask, for the age-restricted night-out check. */
  readonly ask?: string;
  /**
   * T-320: the group's own benign stay names (`ownBenignStays`): like the
   * bundled resorts, not read as a club in the ask or the reply.
   */
  readonly ownPlaces?: readonly string[];
  /**
   * T-238: a place to leave out (one the member said the group already did,
   * `places/alreadyDone.ts`). Its block is not sent; the opener still goes
   * with the first place that is.
   */
  readonly skipPlace?: (place: string) => boolean;
  /**
   * T-240 (§2.7.1 E): in an age-restricted group, whether the place's kind
   * is on the family-safe allowlist (`screenPlaceKinds`). Absent: no kind
   * check (a group with everyone confirmed 18+, or an adult's own DM).
   * False: no link.
   */
  readonly linkable?: (place: string) => boolean;
  /**
   * T-254: builds the place's link in place of the search link (a directions
   * turn, `places/directions.ts`). Called only after every check in
   * `placeLink` passed; undefined: no link. Absent: `mapsLink`.
   */
  readonly buildLink?: (place: string, body: string) => string | undefined;
}

/**
 * T-292 (SAFETY §2.7.1 E): shop words the keyword tagger may not read as
 * alcohol or 18+ ("bottle shop", "smoke shop", "vape shop", "off-licence"),
 * and (r2) the standalone words vape(s), vaping, vaper(s), bottle-o,
 * cigar(s), cigarette(s), cbd, shisha and hookah, in a place's name or
 * lines. In an age-restricted group such a place gets no link, whatever its
 * kind ("Bottle Shop, …, supermarket", "Cloud Nine Vapes, …, pharmacy").
 */
const ADULT_SHOP =
  /\b(?:bottle|smoke|vape|tobacco|cannabis|weed|head|liquor|package) (?:shops?|stores?)\b|\boff[- ]?licen[cs]es?\b|\btobacconists?\b|\bvap(?:es?|ing|ers?)\b|\bbottle[- ]?o\b|\bcigars?\b|\bcigarettes?\b|\bcbd\b|\bshisha\b|\bhookahs?\b/i;

/** Why a place gets no link (tests and the runtime note). */
export type NoLinkReason =
  'empty' | 'personal' | 'private' | 'age_restricted' | 'kind' | 'too_long';

/** The link for one place, or why there is none. */
export function placeLink(
  place: string,
  body: string,
  opts: Pick<
    PlaceMessageOptions,
    'city' | 'members' | 'ageRestricted' | 'privateLeak' | 'linkable' | 'buildLink' | 'ownPlaces'
  >,
): { readonly link: string } | { readonly reason: NoLinkReason } {
  if (sanitizePlaceText(place).length === 0) return { reason: 'empty' };
  const q = screenQueries([place], opts.members);
  if (q.member_name + q.handle + q.phone + q.email > 0 || /(?<![\w.])@[a-z_]/i.test(place))
    return { reason: 'personal' };
  if (opts.privateLeak?.(place) === true) return { reason: 'private' };
  const safeKind = opts.linkable?.(place) === true;
  if (
    opts.ageRestricted &&
    readsAsNightOut(`${place}\n${body}`, {
      bareLateHour: !safeKind,
      ...(opts.ownPlaces !== undefined ? { ownPlaces: opts.ownPlaces } : {}),
    })
  )
    return { reason: 'age_restricted' };
  // T-292: a shop that sells what a child can't buy, whatever kind it was given
  if (opts.ageRestricted && ADULT_SHOP.test(`${place}\n${body}`))
    return { reason: 'age_restricted' };
  // T-240 (§2.7.1 E): only a family-safe kind is the positive condition for a link
  if (opts.linkable !== undefined && !opts.linkable(place)) return { reason: 'kind' };
  // T-254: a directions turn builds its own link, after every check above
  const link =
    opts.buildLink !== undefined ? opts.buildLink(place, body) : mapsLink(place, opts.city);
  return link === undefined ? { reason: 'too_long' } : { link };
}

/**
 * A marked place answer as its messages, in order: one per place (at most
 * `MAX_PLACES`), the opener with the first, each ending in its maps link on
 * its own line when the place may have one. Undefined when the reply has no
 * marker or nothing is left to send (the caller then sends it as plain text).
 */
export function placeMessages(text: string, opts: PlaceMessageOptions): string[] | undefined {
  return placeMessagesWithPlaces(text, opts)?.map((m) => m.text);
}

/** One place message and the marker place it is about (none for a fixed line). */
export interface PlaceMessage {
  readonly text: string;
  /** The marker's place text (kind already taken out by `screenPlaceKinds`). */
  readonly place?: string;
}

/**
 * `placeMessages`, with each message's place kept beside it (SC-20: the
 * meaning check reads a message with the name and kind of its place).
 */
export function placeMessagesWithPlaces(
  text: string,
  opts: PlaceMessageOptions,
): PlaceMessage[] | undefined {
  const all = parsePlaceAnswer(text);
  if (all === undefined) return undefined;
  const kept =
    opts.skipPlace === undefined ? all.blocks : all.blocks.filter((b) => !opts.skipPlace!(b.place));
  // r2 flaw 5: every place was one to leave out; none of them is named
  if (kept.length === 0) return [{ text: ALL_PLACES_DONE_TEXT }];
  const parsed: PlaceAnswer = { intro: all.intro, blocks: kept };
  // Age-restricted group (r2 flaw 1): any night-out reading anywhere in the
  // reply (an opener like "three rooftop bars for tonight:", a later place)
  // or in the ask means no split and no links. The reply goes out as one
  // message and the outbound screen judges it exactly as before T-237.
  // T-240 r2 #5: a bare "till 3" counts only outside a place of a family-safe kind.
  const bareLate =
    BARE_LATE_HOUR.test(parsed.intro.join('\n')) ||
    parsed.blocks.some(
      (b) => opts.linkable?.(b.place) !== true && BARE_LATE_HOUR.test(b.lines.join('\n')),
    );
  if (
    opts.ageRestricted &&
    (readsAsNightOut(text, {
      bareLateHour: false,
      ...(opts.ownPlaces !== undefined ? { ownPlaces: opts.ownPlaces } : {}),
    }) ||
      bareLate ||
      // T-254 r2 #2: an ask that names a nightlife venue ("how do we get to
      // razzmatazz?", "is razzmatazz open late?") or reads as a night out by
      // the same strong signals as a reply, or names drinks, a bar or a club
      // at all ("the sunset drinks cruise"): no split, no links
      (opts.ask !== undefined && askBlocksLinks(opts.ask, opts.ownPlaces)))
  )
    return undefined;
  // r2 flaw 7: a 4th place onward is never dropped silently; its lines ride
  // with the last place's message (no link of their own), within the caps.
  const blocks = parsed.blocks
    .slice(0, MAX_PLACES)
    .map((b, i, arr) =>
      i === arr.length - 1 && parsed.blocks.length > MAX_PLACES
        ? { ...b, extra: parsed.blocks.slice(MAX_PLACES).flatMap((x) => x.lines) }
        : { ...b, extra: [] as string[] },
    );
  const restore = placeNameRestore(opts.ageRestricted, opts.ownPlaces);
  const out: string[] = [];
  /** SC-20: `out[i]`'s place. */
  const outPlace: string[] = [];
  /** r2 flaw 4: keyed on the folded place, so "Manteigaria" and "MANTEIGARIA" link once. */
  const usedPlaces = new Set<string>();
  // the model already said it (in its own words): no second note
  const noteText =
    opts.note !== undefined && !/couldn'?t check/i.test(text) ? opts.note : undefined;
  blocks.forEach((b, i) => {
    const own = cleanBody(b.lines, restore);
    const body = [i === 0 ? cleanBody(parsed.intro, restore) : '', own, cleanBody(b.extra, restore)]
      .filter((x) => x.length > 0)
      .join('\n');
    const got = placeLink(b.place, own, opts);
    let link = 'link' in got ? got.link : undefined;
    const placeKey = fold(sanitizePlaceText(b.place));
    if (link !== undefined && usedPlaces.has(placeKey)) link = undefined;
    // a marker with nothing said about it is not sent (a bare name would be all it had)
    if (body.length === 0) link = undefined;
    const last = i === blocks.length - 1;
    const note = last && noteText !== undefined ? noteText : '';
    const linkRoom = link === undefined ? 0 : 1;
    const noteRoom = note.length > 0 ? 1 : 0;
    let clamped = clampLines(
      body,
      opts.maxLines - linkRoom - noteRoom,
      opts.maxChars -
        (link === undefined ? 0 : link.length + 1) -
        (note.length > 0 ? note.length + 1 : 0),
    );
    if (clamped.length === 0 && body.length > 0 && link !== undefined) {
      // no room for the place's own words next to the link: the words win
      link = undefined;
      clamped = clampLines(
        body,
        opts.maxLines - noteRoom,
        opts.maxChars - (note.length > 0 ? note.length + 1 : 0),
      );
    }
    const parts = [clamped, note, link ?? ''].filter((p) => p.length > 0);
    if (clamped.length === 0 && link === undefined) {
      // nothing of this place survived; a note still goes out with the last message
      if (note.length > 0 && out.length > 0)
        out[out.length - 1] = appendNote(out.at(-1)!, note, opts);
      return;
    }
    if (link !== undefined) usedPlaces.add(placeKey);
    const msg = parts.join('\n');
    if (!out.includes(msg)) {
      out.push(msg);
      outPlace.push(b.place);
    }
  });
  const final = out
    .map((m, i) => ({ text: scrubMarkerRemnants(m, restore), place: outPlace[i]! }))
    .filter((m) => m.text.length > 0);
  return final.length > 0 ? final : undefined;
}

/**
 * A place's lines with every model- or page-written link, bare domain,
 * handle, email and phone number cut (`cleanLinks` with no sources: none is
 * kept). A line with none of them keeps its own punctuation.
 */
function cleanBody(lines: readonly string[], restore?: RestoreName): string {
  return lines
    .map((l) => {
      const cleaned = cleanLinks(l, { maxLines: 99, maxChars: 99_999 });
      return wordsOf(cleaned) === wordsOf(l) ? l.trim() : trimDangling(cleaned);
    })
    .map((l) => scrubMarkerRemnants(l, restore))
    .filter((l) => l.length > 0)
    .join('\n');
}

/** A connector a cut link left hanging at the end of its line ("…the pastries, per"). */
const DANGLING = /(?:[\s,;:–—-]+|\s+(?:per|see|via|at|from|or|call|visit|check))\s*$/i;

/** On a line a link was cut from: trailing "per", "see", "via", "at", "from", "or call", commas. */
export function trimDangling(line: string): string {
  let out = line.trimEnd();
  for (let i = 0; i < 6 && DANGLING.test(out); i += 1) out = out.replace(DANGLING, '');
  return out.trim();
}

/** A line's letters and digits only: what `cleanLinks` changed beyond punctuation. */
function wordsOf(s: string): string {
  return s.replace(/[^\p{L}\p{N}]/gu, '');
}

/** `note` as the last line of an earlier place message, before its link, if it fits. */
function appendNote(msg: string, note: string, opts: PlaceMessageOptions): string {
  const lines = msg.split('\n');
  const tail = lines.at(-1) ?? '';
  // T-254: a directions link is a link line too
  const link =
    tail.startsWith(MAPS_SEARCH_BASE) || tail.startsWith(MAPS_DIRECTIONS_BASE)
      ? lines.pop()!
      : undefined;
  const room = opts.maxChars - note.length - 1 - (link === undefined ? 0 : link.length + 1);
  const body = clampLines(lines.join('\n'), opts.maxLines - 1 - (link === undefined ? 0 : 1), room);
  return [body, note, link ?? ''].filter((p) => p.length > 0).join('\n');
}
