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
 * - No marker, no split: the caller sends the reply as ordinary text.
 */
import type { Member } from '@trav/core';
import { safety } from '@trav/core';
import { loadAllTicketInventories } from '@trav/adapters';
import { stripInvisible } from '../untrusted.js';
import { cleanLinks, screenQueries } from '../websearch/screen.js';

/** At most this many place messages per answer. */
export const MAX_PLACES = 3;
/** Sanitised place text longer than this is cut at a word. */
export const PLACE_TEXT_MAX = 80;
/** A built link longer than this is not sent (it would crowd out the place's own lines). */
export const MAPS_LINK_MAX = 160;
export const MAPS_SEARCH_BASE = 'https://www.google.com/maps/search/';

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
export function placeNameRestore(ageRestricted: boolean): RestoreName | undefined {
  return ageRestricted ? (name, line) => !readsAsNightOut(`${name}\n${line}`) : undefined;
}

/** A marker opener anywhere in a line ("[map:", "[[map:"), for the bracket scan. */
const MARKER_OPEN = /\[(\[?)[ \t]*map[ \t]*:/gi;

interface MarkerSpan {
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
function markerSpans(line: string): MarkerSpan[] {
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
function markerName(place: string): string {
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

// ---------- age-restricted groups (T-237 r2) ----------

/**
 * Late hours and night-out wording the keyword tagger does not read as
 * nightlife: "open till 2am", "until 01:30", "late", "dj", "after dark".
 */
const LATE_WORDING =
  /\b0?[1-6](?:[:.]\d\d)?\s?a\.?m\b|\b(?:till|until|til|to)\s+0?[1-6](?:[:.h]\d\d|h)\b|\b0[1-6][:.]\d\d\b|\bmidnight\b|\blate\b|\bdjs?\b|\bafter dark\b|\bdanc(?:e|es|ing)\b|\bdance ?floor\b|\bnight ?out\b|\bbottle service\b|\bcover charge\b|\bbouncers?\b|\bpre-?drinks?\b/i;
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
 * Whether text reads as nightlife or alcohol for an age-restricted group: the
 * shared keyword tagger, late-hours wording, or a venue the bundled
 * inventories mark nightlife, alcohol or 18+.
 */
export function readsAsNightOut(text: string): boolean {
  if (safety.isRestrictedContent(safety.detectContentTags(text))) return true;
  if (LATE_WORDING.test(text)) return true;
  const f = ` ${fold(text)} `;
  return restrictedVenueNames().some((v) => f.includes(` ${v} `));
}

/** The member's ask is for a night out (restricted words, or "tonight" with drinks/club/bar words). */
export function askIsNightOut(ask: string): boolean {
  if (safety.isRestrictedContent(safety.detectContentTags(ask))) return true;
  return /\btonight\b/i.test(ask) && NIGHT_ASK.test(ask);
}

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
   * T-238: a place to leave out (one the member said the group already did,
   * `places/alreadyDone.ts`). Its block is not sent; the opener still goes
   * with the first place that is.
   */
  readonly skipPlace?: (place: string) => boolean;
}

/** Why a place gets no link (tests and the runtime note). */
export type NoLinkReason = 'empty' | 'personal' | 'private' | 'age_restricted' | 'too_long';

/** The link for one place, or why there is none. */
export function placeLink(
  place: string,
  body: string,
  opts: Pick<PlaceMessageOptions, 'city' | 'members' | 'ageRestricted' | 'privateLeak'>,
): { readonly link: string } | { readonly reason: NoLinkReason } {
  if (sanitizePlaceText(place).length === 0) return { reason: 'empty' };
  const q = screenQueries([place], opts.members);
  if (q.member_name + q.handle + q.phone + q.email > 0 || /(?<![\w.])@[a-z_]/i.test(place))
    return { reason: 'personal' };
  if (opts.privateLeak?.(place) === true) return { reason: 'private' };
  if (opts.ageRestricted && readsAsNightOut(`${place}\n${body}`))
    return { reason: 'age_restricted' };
  const link = mapsLink(place, opts.city);
  return link === undefined ? { reason: 'too_long' } : { link };
}

/**
 * A marked place answer as its messages, in order: one per place (at most
 * `MAX_PLACES`), the opener with the first, each ending in its maps link on
 * its own line when the place may have one. Undefined when the reply has no
 * marker or nothing is left to send (the caller then sends it as plain text).
 */
export function placeMessages(text: string, opts: PlaceMessageOptions): string[] | undefined {
  const all = parsePlaceAnswer(text);
  if (all === undefined) return undefined;
  const kept =
    opts.skipPlace === undefined ? all.blocks : all.blocks.filter((b) => !opts.skipPlace!(b.place));
  // r2 flaw 5: every place was one to leave out; none of them is named
  if (kept.length === 0) return [ALL_PLACES_DONE_TEXT];
  const parsed: PlaceAnswer = { intro: all.intro, blocks: kept };
  // Age-restricted group (r2 flaw 1): any night-out reading anywhere in the
  // reply (an opener like "three rooftop bars for tonight:", a later place)
  // or in the ask means no split and no links. The reply goes out as one
  // message and the outbound screen judges it exactly as before T-237.
  if (
    opts.ageRestricted &&
    (readsAsNightOut(text) || (opts.ask !== undefined && askIsNightOut(opts.ask)))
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
  const restore = placeNameRestore(opts.ageRestricted);
  const out: string[] = [];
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
    if (!out.includes(msg)) out.push(msg);
  });
  const final = out.map((m) => scrubMarkerRemnants(m, restore)).filter((m) => m.length > 0);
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
  const link = lines.at(-1)?.startsWith(MAPS_SEARCH_BASE) === true ? lines.pop()! : undefined;
  const room = opts.maxChars - note.length - 1 - (link === undefined ? 0 : link.length + 1);
  const body = clampLines(lines.join('\n'), opts.maxLines - 1 - (link === undefined ? 0 : 1), room);
  return [body, note, link ?? ''].filter((p) => p.length > 0).join('\n');
}
