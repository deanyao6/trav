/**
 * T-364 (+ T-291), SAFETY §2.7.1 E "Sentence salvage": in an age-restricted
 * lane, a model-written reply to an INNOCENT ask ("where's good for
 * breakfast?") that the keyword screen would hold whole for one sentence
 * about a bar or a drink keeps its other sentences. Pure: the screen, the
 * name reader and the name matcher are passed in by the loop.
 *
 * The reply is cut into units (`proseUnits`): sentences (`splitSentences`,
 * line by line), place markers and link lines. Then:
 *  1. every sentence the keyword screen holds is dropped, and so is every
 *     sentence with a strong night-out reading ("open till 2am, dj on
 *     fridays"); (r2 #2) a KEPT sentence with nightlife, adult or couple
 *     context the screen has no word for, a 9pm-to-4am time or a child left
 *     out (`keptSentenceRisky`) fails the whole salvage; a place block goes whole (the marker, its lines up to the next
 *     marker) when its marker name is held, or when a dropped sentence in it
 *     names no other place (it is about that place; r1 #6: a restaurant's
 *     rum punch takes the restaurant too); a dropped sentence before the
 *     first place that frames the places ("three rooftop bars for tonight:",
 *     a count opener, or naming no place and not only a drink) fails the
 *     salvage;
 *  2. a sentence that refers back to a dropped one is dropped too: directly
 *     after it (no kept marker between), starting with a pronoun or "also",
 *     "plus", "and", "but", "so"…, or with "it / they / there … also / too"
 *     anywhere in it; one after another;
 *  3. it fails (the caller sends the held-reply fallback, as before) when:
 *     more than half the sentences were dropped; a dropped sentence names a
 *     place the reply keeps (its marker); a kept sentence or marker names a
 *     place a dropped one named (SC-25's matcher, `names`) or shares a
 *     distinctive word with a dropped one; what is left is only an opener or
 *     subjectless fragments (T-294, T-365); or the kept text, read whole, is
 *     still held by the screen;
 *  4. (r1 #1) a dropped place poisons what follows. It fails when a dropped
 *     sentence or block comes before the first kept one; when, after a
 *     dropped unit that names or introduces a place (a marker, a name the
 *     reader finds, "a / the bar", "the pub"…), a kept sentence does not
 *     name a place of its own (only a new kept place block ends it); and
 *     when a kept sentence outside a kept place block has no subject of its
 *     own: a named, kept place, or an explicit safe thing (the beach, the
 *     airport, the weather, a time…), never one that leans on something
 *     earlier ("too", "also", "the view", "the food", "dress code", a
 *     pronoun, "there", no noun subject at all).
 * The loop sends a salvage only when the live meaning check read the kept
 * text and said "no" (r1 #3); offline it never goes.
 * A count opener whose count the kept places no longer match goes (T-365).
 */
import {
  countOpenerStale,
  isSubjectlessFragment,
  openerOnly,
  placeCountOpener,
  COUNT_OPENER,
} from './leftovers.js';
import { markerName, markerSpans } from './maps.js';
import { BARE_NIGHT_HOUR, nightClockIn } from './nightHours.js';

/** One piece of a reply. */
export interface ProseUnit {
  readonly kind: 'sentence' | 'marker' | 'link' | 'blank';
  /** As written (a marker unit: the marker's own text). */
  readonly text: string;
  /** Its line in the reply (0-based). */
  readonly line: number;
  /** Its place block: -1 before the first marker line, then one per marker line. */
  readonly block: number;
}

/**
 * Words before a "." that never end a sentence: titles, street and place
 * abbreviations, "approx.", "min.", "e.g.". Lower case, no dot.
 */
const ABBREVIATIONS: ReadonlySet<string> = new Set(
  (
    'st mt ft dr mr mrs ms mx jr sr prof rev gen capt sgt lt col ave av rd blvd hwy ln pl sq ' +
    'ct cres pkwy rte apt bldg no nos vs etc approx est min mins hr hrs sec secs km mi ' +
    'tel ph intl dept univ inc ltd corp jan feb apr jun jul aug sep sept oct nov dec ' +
    'tue tues thu thur thurs fri e.g i.e a.m p.m eg ie am pm u.s uk'
  ).split(' '),
);

/** Closing marks that belong to the sentence before the break ("great." / "(book ahead!)"). */
const CLOSERS = new Set(['"', "'", '”', '’', ')', ']', '»']);

/**
 * One line cut into sentences, as written (each trimmed). A break is ".",
 * "!" or "?" (a run of them, "?!") then any closing quote or bracket, then
 * white space and more text. Never a break: an ellipsis ("...", "…": what
 * follows is read with it, the cautious way), a dot after an abbreviation
 * ("st. regis", "approx. 5 min") or a single letter ("D. Buoy's", "u.s."),
 * a list number at the line's start ("1. coco bistro"), a dot inside a
 * number, time or price ("$12.50", "7.30pm"), or anything inside a place
 * marker or a link. Emoji and other marks stay with their sentence.
 */
export function splitSentences(line: string): string[] {
  // markers and links are one piece each: their dots and brackets never break
  const keep: string[] = [];
  const hide = (s: string): string => {
    keep.push(s);
    return `\uE000${keep.length - 1}\uE000`;
  };
  let masked = '';
  let at = 0;
  for (const s of markerSpans(line)) {
    masked += line.slice(at, s.start) + hide(line.slice(s.start, s.end));
    at = s.end;
  }
  masked += line.slice(at);
  // a link's own last character is never an end mark ("see https://x.com/a.b. it has…")
  masked = masked.replace(/\b(?:https?:\/\/|www\.)\S*[^\s.,!?;:)\]'"]/giu, (m) => hide(m));
  const restore = (s: string): string =>
    s.replace(/\uE000(\d+)\uE000/gu, (_m, i: string) => keep[Number(i)] ?? '');

  const out: string[] = [];
  let start = 0;
  let i = 0;
  while (i < masked.length) {
    const c = masked[i]!;
    if (c !== '.' && c !== '!' && c !== '?') {
      i += 1;
      continue;
    }
    // the whole run of end marks
    let j = i;
    while (j < masked.length && /[.!?]/u.test(masked[j]!)) j += 1;
    const run = masked.slice(i, j);
    // an ellipsis, written as dots or as one character, never breaks
    const ellipsis = /\.\.|…/u.test(run) || masked[i - 1] === '…';
    while (j < masked.length && CLOSERS.has(masked[j]!)) j += 1;
    const space = /^[ \t]+/u.exec(masked.slice(j));
    if (space === null || j + space[0].length >= masked.length || ellipsis) {
      i = j;
      continue;
    }
    if (run === '.' || run.startsWith('.')) {
      const before = masked.slice(start, i);
      const word = /([\p{L}\p{N}.]+)$/u.exec(before)?.[1] ?? '';
      const bare = word.toLowerCase().replace(/^\.+/u, '');
      const lead = before.slice(0, before.length - word.length);
      const listNumber = /^\d{1,2}$/u.test(word) && /^\s*$/u.test(lead) && start === 0;
      if (
        ABBREVIATIONS.has(bare) ||
        ABBREVIATIONS.has(bare.replace(/\.$/u, '')) ||
        /^\p{L}$/u.test(bare) ||
        /^(?:\p{L}\.)+\p{L}?$/u.test(bare) ||
        listNumber
      ) {
        i = j;
        continue;
      }
    }
    out.push(masked.slice(start, j));
    start = j + space[0].length;
    i = start;
  }
  out.push(masked.slice(start));
  return out.map((s) => restore(s).trim()).filter((s) => s.length > 0);
}

/** A line that is only a link (the code's own maps link, or one the model wrote). */
const LINK_LINE = /^\s*(?:https?:\/\/|www\.)\S+\s*$/iu;

/** A reply cut into units, line by line (see `ProseUnit`). */
export function proseUnits(text: string): ProseUnit[] {
  const units: ProseUnit[] = [];
  let block = -1;
  text.split('\n').forEach((line, n) => {
    if (line.trim().length === 0) {
      units.push({ kind: 'blank', text: '', line: n, block });
      return;
    }
    if (LINK_LINE.test(line)) {
      units.push({ kind: 'link', text: line.trim(), line: n, block });
      return;
    }
    // a line with a marker starts a new block (as `parsePlaceAnswer` and `screenPlaceKinds` read it)
    if (markerSpans(line).length > 0) block += 1;
    for (const s of splitSentences(line)) {
      const spans = markerSpans(s);
      let outside = s;
      for (let k = spans.length - 1; k >= 0; k -= 1)
        outside = outside.slice(0, spans[k]!.start) + outside.slice(spans[k]!.end);
      const onlyMarker = spans.length > 0 && /^[\s·•*\-–—:|,.]*$/u.test(outside);
      units.push({ kind: onlyMarker ? 'marker' : 'sentence', text: s, line: n, block });
    }
  });
  return units;
}

/** The place names of a unit's markers ("Coco Bistro"). */
export function unitMarkerNames(text: string): string[] {
  return markerSpans(text)
    .map((s) => (s.place === undefined ? '' : markerName(s.place)))
    .filter((n) => n.length > 0);
}

/** A unit's words as a reader sees them: each marker becomes its place name. */
export function proseOf(text: string): string {
  const spans = markerSpans(text);
  let out = text;
  for (let k = spans.length - 1; k >= 0; k -= 1) {
    const s = spans[k]!;
    out = `${out.slice(0, s.start)} ${s.place === undefined ? '' : markerName(s.place)} ${out.slice(s.end)}`;
  }
  return out.replace(/[ \t]{2,}/gu, ' ').trim();
}

/**
 * A sentence that refers back to the one before it: it opens with a pronoun,
 * a demonstrative or a joining word ("it also…", "they do…", "there's
 * also…", "and…", "plus…", "that one…"), or has "it / they / there … also /
 * too" or "as well" anywhere.
 */
const REFERS_BACK_START =
  /^(?:[-–—•*·]\s*)?(?:it|it's|its|they|they're|theyre|their|them|there|there's|theres|that|that's|thats|this|these|those|he|she|his|her|which|both|same|also|plus|and|but|or|so|then|too|though|while|either|one|ones|the place|the spot|the bar|the drinks?|its own|next door|right next|nearby|inside|upstairs|downstairs|after that|afterwards?)\b/iu;
const REFERS_BACK_ANY =
  /\b(?:it|they|there|that one|that place|the place|the spot)\b[^.!?]*\b(?:also|too|as well)\b|\bas well\b|\bthere'?s also\b|\bthey do\b|\bit does\b/iu;

/** Why a salvage fails (the held-reply fallback goes, as before). */
export type SalvageFail =
  | 'risky'
  | 'dropped_first'
  | 'poisoned'
  | 'no_subject'
  | 'too_many'
  | 'frames_places'
  | 'names_kept_place'
  | 'kept_names_dropped'
  | 'shared_word'
  | 'opener_only'
  | 'recheck';

export type SalvageResult =
  | { readonly kind: 'clean' }
  | { readonly kind: 'failed'; readonly reason: SalvageFail }
  | {
      readonly kind: 'salvaged';
      /** The reply with the dropped sentences and blocks taken out (markers kept). */
      readonly text: string;
      /** Sentences dropped (held, referring back, or in a dropped block). */
      readonly dropped: number;
      /** Sentences in the reply. */
      readonly total: number;
      /** Places the dropped units named (marker names and the names the reader found). */
      readonly names: readonly string[];
    };

export interface SalvageOptions {
  /** The keyword screen would hold this prose (a sentence, a marker's name, the kept text). */
  readonly held: (prose: string) => boolean;
  /**
   * A strong night-out reading the keyword screen does not hold ("open till 2am, dj on
   * fridays": `readsAsNightOut`): dropped too, and the kept text must not have one.
   */
  readonly night: (prose: string) => boolean;
  /**
   * r1 #3, r2 #2: a sentence the salvage may never keep (`keptSentenceRisky`: nightlife, adult
   * or couple context the screen has no word for, a 9pm-to-4am time, a child left out). A KEPT
   * sentence with one fails the whole salvage.
   */
  readonly risky: (prose: string) => boolean;
  /** The sentence's restricted reading is a drink only ("rum punch"), no bar, club or night. */
  readonly drinkOnly: (prose: string) => boolean;
  /**
   * r1 #1: `prose` names a place of its own that is not one of the reply's markers: the trip's
   * areas, the group's stay, a restaurant-shaped name ("coco bistro"). Never a bar.
   */
  readonly ownPlaceIn: (prose: string) => boolean;
  /** The places a dropped sentence names (a listed venue, a bar-shaped name…). */
  readonly namesIn: (prose: string) => readonly string[];
  /** `prose` names one of `places` (SC-25's matcher: `droppedNameForms` + `namesDroppedPlace`). */
  readonly names: (prose: string, places: readonly string[]) => boolean;
  /** A word that says nothing of a place on its own (ordinary, an area, a member's name). */
  readonly ordinary: (word: string) => boolean;
}

/**
 * r1 #1: a dropped sentence that names or introduces a place ("there is a great bar right by
 * the villa", "the pub on leeward does trivia"): what follows may be about it.
 */
const INTRODUCES_PLACE =
  /\b(?:bars?|pubs?|clubs?|nightclubs?|lounges?|taverns?|saloons?|cantinas?|brewery|breweries|taprooms?|speakeasy|rooftops?|terraces?|decks?|shacks?|venues?|spots?|places?|joints?)\b/iu;

/** r1 #1: a start that leans on something said before it. */
const LEANS_START =
  /^(?:[-–—•*·]\s*)?(?:too|also|plus|and|but|so|then|or|though|while|it|it's|its|they|they're|their|them|there|there's|here|here's|this|that|that's|these|those|he|she|his|her|which|both|same|either|one|ones|same|other|another|again|inside|nearby|next door|upstairs|downstairs|after|afterwards?)\b/iu;

/** The verbs that end a sentence's subject ("the beach IS calm"). */
const SUBJECT_ENDS =
  /\b(?:is|are|was|were|has|have|had|does|do|did|can|could|will|would|should|may|might|opens?|closes?|runs?|gets?|looks?|feels?|serves?|sits?|starts?|ends?|makes?|takes?|stays?|goes|go|offers?|rents?|leaves?|lands?|departs?|arrives?)\b/iu;

/** Head words a subject may not have: they lean on a place said before ("the view", "the food"). */
const LEANING_NOUNS =
  /\b(?:view|views|food|menu|vibe|vibes|drinks?|service|staff|place|spot|crowd|music|dress|code|prices?|decor|atmosphere|deck|terrace|rooftop|patio|bar|pub|club|lounge|it|they|there|this|that|one|ones|everything|everyone|nobody|someone)\b/iu;

/** Explicit safe things a sentence may be about on its own. */
const SAFE_SUBJECT =
  /\b(?:beach|beaches|sand|water|reef|ocean|sea|bay|pool|pools|airport|weather|forecast|rain|sun|sunrise|sunset|fireworks|tide|ferry|boat|boats|tour|tours|snorkel(?:ing|ling)?|kayaks?|kayaking|island|park|playground|market|museum|trail|hike|villa|hotel|room|taxi|cab|drive|walk|flight|breakfast|brunch|lunch|dinner)\b/iu;

/** A subject that is a time ("at 7", "9am", "sunset tonight is at 7:45"). */
const TIME_SUBJECT = /^(?:at |from |by |around |before |until |till )?\d/iu;

/**
 * r1 #1: the sentence has a subject of its own: the words before its first verb name a kept
 * or own place, an explicit safe thing or a time, and none leans on something earlier.
 */
function hasOwnSubject(prose: string, namesOwnPlace: (p: string) => boolean): boolean {
  const p = prose.trim().replace(/[.!?:]+$/u, '');
  if (LEANS_START.test(p)) return false;
  const m = SUBJECT_ENDS.exec(p);
  if (m === null) return false; // no verb, no noun subject ("smart casual.", "good burgers too.")
  const subject = p.slice(0, m.index).trim();
  if (subject.length === 0 || subject.split(/\s+/u).length > 8) return false;
  if (LEANING_NOUNS.test(subject) && !namesOwnPlace(subject)) return false;
  return namesOwnPlace(subject) || SAFE_SUBJECT.test(subject) || TIME_SUBJECT.test(subject);
}

/** A sentence that only opens (ends in a colon, or a count opener) or names nothing (T-365). */
function noSubstance(prose: string): boolean {
  const l = prose.trim();
  return /[:：]$/u.test(l) || COUNT_OPENER.test(l) || isSubjectlessFragment(l);
}

/** Distinctive words of `prose`: 4+ letters, folded, not ordinary. */
function distinctive(prose: string, ordinary: (w: string) => boolean): Set<string> {
  const words = prose
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’]s\b/gu, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 4 && !/^\d+$/u.test(w) && !ordinary(w));
  return new Set(words);
}

/** T-364: the sentence salvage (see the file comment). */
export function salvageProse(text: string, opts: SalvageOptions): SalvageResult {
  const units = proseUnits(text);
  const dropped = new Set<number>();
  /** Held by the keyword screen (what starts a salvage), or a strong night-out reading. */
  const heldUnit = new Set<number>();
  units.forEach((u, k) => {
    if (u.kind !== 'sentence') return;
    const p = proseOf(u.text);
    if (opts.held(p)) {
      heldUnit.add(k);
      dropped.add(k);
    } else if (opts.night(p)) dropped.add(k);
  });
  // a block whose marker name is held or reads as a night out goes whole
  const droppedBlocks = new Set<number>();
  units.forEach((u) => {
    if (u.kind === 'marker' && unitMarkerNames(u.text).some((n) => opts.held(n) || opts.night(n)))
      droppedBlocks.add(u.block);
  });
  const blockPlace = new Map<number, string>();
  for (const u of units)
    if (u.block >= 0 && !blockPlace.has(u.block)) {
      const spans = markerSpans(u.text);
      const place = spans.find((x) => x.place !== undefined)?.place;
      if (place !== undefined) blockPlace.set(u.block, place);
    }
  const hasMarkers = blockPlace.size > 0;
  if (heldUnit.size === 0 && droppedBlocks.size === 0) return { kind: 'clean' };
  for (const k of dropped) {
    const u = units[k]!;
    const p = proseOf(u.text);
    const namesOther = opts.namesIn(p).length > 0;
    if (u.block < 0) {
      // the opener frames the places after it ("three rooftop bars for tonight:"): no salvage
      if (
        hasMarkers &&
        (/[:：]\s*$/u.test(p) || COUNT_OPENER.test(p) || placeCountOpener(p) !== undefined)
      )
        return { kind: 'failed', reason: 'frames_places' };
      if (hasMarkers && !namesOther && !opts.drinkOnly(p))
        return { kind: 'failed', reason: 'frames_places' };
      continue;
    }
    // inside a place's block and naming no other place, it is about that place: the place goes
    // with it, a restaurant's rum punch too (r1 #6)
    if (!namesOther) droppedBlocks.add(u.block);
  }
  units.forEach((u, k) => {
    if (u.block >= 0 && droppedBlocks.has(u.block) && u.kind !== 'blank') dropped.add(k);
  });
  // 2. a sentence that refers back to a dropped one, directly after it
  let prevDropped = false;
  units.forEach((u, k) => {
    if (u.kind === 'blank' || u.kind === 'link') return;
    if (u.kind === 'marker') {
      prevDropped = dropped.has(k);
      return;
    }
    if (!dropped.has(k) && prevDropped) {
      const p = proseOf(u.text);
      if (REFERS_BACK_START.test(p) || REFERS_BACK_ANY.test(p)) dropped.add(k);
    }
    prevDropped = dropped.has(k);
  });
  const sentences = units.flatMap((u, k) => (u.kind === 'sentence' ? [k] : []));
  // r2 #2: a kept sentence with risky context fails the whole salvage, and so does a bare
  // evening hour ("at 10") right after a dropped sentence
  let prevSentenceDropped = false;
  for (let k = 0; k < units.length; k += 1) {
    const u = units[k]!;
    if (u.kind === 'marker') prevSentenceDropped = dropped.has(k);
    if (u.kind !== 'sentence') continue;
    if (!dropped.has(k)) {
      const p = proseOf(u.text).toLowerCase();
      if (opts.risky(p)) return { kind: 'failed', reason: 'risky' };
      if (prevSentenceDropped && BARE_NIGHT_HOUR.test(p))
        return { kind: 'failed', reason: 'risky' };
    }
    prevSentenceDropped = dropped.has(k);
  }
  const droppedSentences = sentences.filter((k) => dropped.has(k)).length;
  // 3. the limits
  if (droppedSentences * 2 > sentences.length) return { kind: 'failed', reason: 'too_many' };
  const keptUnits = units.filter((_u, k) => !dropped.has(k));
  const droppedUnits = units.filter((_u, k) => dropped.has(k));
  const keptPlaces = [...new Set(keptUnits.flatMap((u) => unitMarkerNames(u.text)))];
  // 4. (r1 #1) a dropped place poisons what follows; every kept sentence has its own subject
  const namesOwnPlace = (p: string): boolean =>
    (keptPlaces.length > 0 && opts.names(p, keptPlaces)) || opts.ownPlaceIn(p);
  let poisoned = false;
  let seenKept = false;
  for (let k = 0; k < units.length; k += 1) {
    const u = units[k]!;
    if (u.kind !== 'sentence' && u.kind !== 'marker') continue;
    const p = proseOf(u.text);
    if (dropped.has(k)) {
      if (!seenKept) return { kind: 'failed', reason: 'dropped_first' };
      if (u.kind === 'marker' || opts.namesIn(p).length > 0 || INTRODUCES_PLACE.test(p))
        poisoned = true;
      continue;
    }
    seenKept = true;
    if (u.kind === 'marker') {
      poisoned = false; // a new kept place block
      continue;
    }
    if (poisoned && !namesOwnPlace(p)) return { kind: 'failed', reason: 'poisoned' };
    // the prose outside a kept place block (a place block's lines are about its marker); an
    // opener before the kept places ("coco bistro is the pick:", "two good ones:") frames them
    const opener = u.block < 0 && keptPlaces.length > 0 && /[:：]\s*$/u.test(p);
    if (u.block < 0 && !opener && !hasOwnSubject(p, namesOwnPlace))
      return { kind: 'failed', reason: 'no_subject' };
  }
  const names: string[] = [];
  for (const u of droppedUnits) {
    for (const n of [...unitMarkerNames(u.text), ...opts.namesIn(proseOf(u.text))])
      if (n.trim().length > 0 && !names.includes(n)) names.push(n);
  }
  // a dropped sentence about a place the reply keeps: that place is not clean
  for (const u of droppedUnits)
    if (u.kind === 'sentence' && keptPlaces.length > 0 && opts.names(proseOf(u.text), keptPlaces))
      return { kind: 'failed', reason: 'names_kept_place' };
  const keptProse = keptUnits.filter((u) => u.kind === 'sentence' || u.kind === 'marker');
  if (names.length > 0)
    for (const u of keptProse)
      if (
        opts.names(proseOf(u.text), names) ||
        unitMarkerNames(u.text).some((n) => opts.names(n, names))
      )
        return { kind: 'failed', reason: 'kept_names_dropped' };
  const droppedWords = new Set(
    droppedUnits.flatMap((u) => [...distinctive(proseOf(u.text), opts.ordinary)]),
  );
  for (const u of keptProse)
    for (const w of distinctive(proseOf(u.text), opts.ordinary))
      if (droppedWords.has(w)) return { kind: 'failed', reason: 'shared_word' };
  // rebuild, line by line
  const lines = new Map<number, string[]>();
  const blankLines = new Set<number>();
  units.forEach((u, k) => {
    if (u.kind === 'blank') blankLines.add(u.line);
    if (dropped.has(k) || u.kind === 'blank') return;
    lines.set(u.line, [...(lines.get(u.line) ?? []), u.text]);
  });
  const lineCount = text.split('\n').length;
  let out: string[] = [];
  for (let n = 0; n < lineCount; n += 1) {
    if (blankLines.has(n)) out.push('');
    const parts = lines.get(n);
    if (parts !== undefined) out.push(parts.join(' '));
  }
  // T-365: a count opener before the first place whose count the kept places no longer match
  const keptMarkerCount = keptPlaces.length;
  if (droppedBlocks.size > 0) {
    const firstMarker = out.findIndex((l) => markerSpans(l).length > 0);
    out = out.filter(
      (l, n) => (firstMarker >= 0 && n >= firstMarker) || !countOpenerStale(l, keptMarkerCount),
    );
  }
  const kept = out
    .join('\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
  const keptSentences = proseUnits(kept).filter((u) => u.kind === 'sentence');
  const keptRead = kept.split('\n').map(proseOf).join('\n');
  if (keptSentences.every((u) => noSubstance(proseOf(u.text))) || openerOnly(keptRead))
    return { kind: 'failed', reason: 'opener_only' };
  if (opts.held(keptRead) || opts.night(keptRead)) return { kind: 'failed', reason: 'recheck' };
  return {
    kind: 'salvaged',
    text: kept,
    dropped: droppedSentences,
    total: sentences.length,
    names,
  };
}

// ---------- r1 #2: which asks a salvage may answer ----------

/** A meal, a daytime activity, the weather, or getting somewhere: what a salvage may answer. */
const ALLOWED_TOPIC =
  /\b(?:breakfast|brunch|lunch|dinner|snacks?|coffee|ice[ -]?cream|food|eat|eating|restaurants?|cafes?|café|bakery|bakeries|beach|beaches|snorkel(?:ing|ling)?|swim|swimming|pool|boat|boats|tours?|hike|hiking|kayak(?:ing)?|shop|shops|shopping|market|markets|museums?|parks?|playgrounds?|weather|forecast|rain|raining|sunny|windy|how far|how long|how do we get|how to get|get to|directions|distance|walk to|drive to)\b/iu;

/** Sunrise or sunset as a TIME ("what time is sunset?", "when's sunrise"). */
const SUN_TIME = /\b(?:what time|when)(?:'s| is| does)?\b[^?]*\b(?:sunset|sunrise)\b/iu;

/** Night, adult and drink words: an ask with one is never salvaged (the old fallback). */
const DENIED = new RegExp(
  [
    // night and late
    "\\b(?:tonight|tonite|after dinner|after dark|late|later|lively|fun tonight|night|nights|nightlife|evening|nye|new year'?s|midnight)\\b",
    // adults, couples, leaving the children out (r2 #1)
    '\\b(?:adults?|grown[- ]?ups?|parents|mom and dad|dad and mom|just us|just the two|for two|couples?|date|date night|romantic|romance|candle\\w*|honeymoon|anniversary|hang ?out|little ones|sitter|babysit\\w*)\\b',
    // drinks, bars and night venues
    '\\b(?:drinks?|drinking|bottomless|happy hour|wine|beer|cocktails?|rum|champagne|prosecco|mimosas?|margaritas?|shots?|booze|tequila|vodka|bars?|pubs?|clubs?|lounges?|swim[- ]?up|casino|casinos|strip|brewery|breweries|distillery|karaoke|hookah|shisha|cigars?|rooftop)\\b',
    // games, parties, music
    '\\b(?:watch the game|game|games|party|parties|music|dance|dancing|band|bands|dj|live music)\\b',
    // "somewhere after", "and then", a trailing "after" / "afterwards" (r2 #1)
    '\\b(?:somewhere after|and then|then somewhere)\\b|\\bafter(?:wards?)?\\s*[?.!]*\\s*$',
  ].join('|'),
  'iu',
);

/** Words for a child (r2 #1, #2). */
const CHILD_WORDS =
  'kids?|kiddos?|children|child|teens?|teenagers?|little ones|toddlers?|bab(?:y|ies)|minors?|son|daughter';

/** Escape `s` for a RegExp. */
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** The child words plus the non-adult members' names and aliases, as one alternation. */
function childAlternation(notAdultNames: readonly string[]): string {
  const names = notAdultNames
    .map((n) => n.toLowerCase().trim())
    .filter((n) => n.length >= 2)
    .map(escapeRe);
  return [CHILD_WORDS, ...names].join('|');
}

/**
 * r2 #1: an ask that leaves the children out: "without (the) kids / lily", "kids asleep",
 * "the kids are in bed", "once lily's down", "lily's at the sitter".
 */
function leavesChildrenOutAsk(a: string, notAdultNames: readonly string[]): boolean {
  const c = childAlternation(notAdultNames);
  return (
    new RegExp(`\\bwithout (?:the |our |my )?(?:${c})\\b`, 'u').test(a) ||
    new RegExp(
      `\\b(?:${c})(?: are| is|'s|'re)? (?:asleep|sleeping|in bed|down|gone to bed|at the sitter|with the sitter|with a sitter)\\b`,
      'u',
    ).test(a)
  );
}

/**
 * r1 #2 (SAFETY §2.7.1 E): an allow-list, not a deny list. A salvage may answer only an ask
 * about a meal (breakfast, brunch, lunch, dinner, snack, coffee, ice cream, food, eat,
 * restaurant, cafe, bakery), a daytime activity (beach, snorkel, swim, pool, boat, tour, hike,
 * kayak, shop, market, museum, park, playground, kids), the weather, sunrise or sunset as a
 * time, getting somewhere (distance or directions), or the group's own stay by name
 * (`ownStays`); and only when it has no night, adult or drink word (`DENIED`: tonight, after
 * dinner, after 9 / 10 / 11 pm, after dark, late, lively, night, nightlife, adults,
 * grown-ups, parents, "mom and dad", "just us", date night, hang out, drinks, "watch the
 * game", party, music, dance, band, a bar word). Open asks ("what's near the hotel?", "plans
 * for tomorrow") are not on it: they keep the old fallback.
 */
export function salvageAskAllowed(
  ask: string,
  ownStays: readonly string[] = [],
  /** r2 #1: the names and aliases of every member who is not a confirmed adult. */
  notAdultNames: readonly string[] = [],
): boolean {
  const a = ask
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’‘]/gu, "'")
    .replace(/^\s*@?trav\b[\s,:]*/u, '');
  // the own stay's name is read as the stay ("grace bay club" is no club), whole words only
  let masked = a;
  let namesStay = false;
  for (const st of ownStays) {
    const n = st.toLowerCase().trim();
    if (n.length < 3) continue;
    const re = new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}\\b`, 'gu');
    if (re.test(masked)) {
      namesStay = true;
      masked = masked.replace(re, ' stay ');
    }
  }
  if (masked.trim().length === 0 || DENIED.test(masked)) return false;
  if (nightClockIn(masked) || leavesChildrenOutAsk(masked, notAdultNames)) return false; // r2 #1
  return namesStay || ALLOWED_TOPIC.test(masked) || SUN_TIME.test(masked);
}

// ---------- round 3: the switch ----------

/**
 * T-364 round 3 (SAFETY §2.7.1 E): `TRAV_FAMILY_SALVAGE`. The sentence salvage is experimental
 * and ships OFF: it is on only for the exact value `on`; unset, empty or anything else ("1",
 * "true", "ON ") is off. Not for a line with a minor in the chat.
 */
export function familySalvageFromEnv(raw: string | undefined): 'on' | 'off' {
  return raw === 'on' ? 'on' : 'off';
}

// ---------- r1 #3, r2 #2: what a KEPT sentence may never have ----------

/**
 * Nightlife, adult and couple context the keyword screen has no word for: a kept sentence with
 * one fails the whole salvage (r2 #2; the old fallback). "coco bistro is great for grown ups",
 * "the party starts at 11", "come back at night, the vibe changes", "mom and dad, sneak away".
 */
const KEPT_RISKY =
  /\b(?:part(?:y|ies)|bands?|djs?|vibes?|crowds?|crowded|late|later tonight|at night|after dark|tonight|sneak|sneaking|grown[- ]?ups?|adults?|parents|mom and dad|dad and mom|dates?|date night|romantic|romance|candle\w*|quieter|quiet one|just the two of you|just you two|for two|couples?|honeymoon|sitter|babysit\w*|gets going|happy hour|nightcap)\b/u;

/** Words that leave a child out when they share a sentence with one (r2 #2). */
const LEAVES_OUT =
  /\b(?:without|asleep|sleeping|in bed|bedtime|down|stays? home|staying home|stays|staying|stay behind|sitter|babysit\w*|leave|leaving|left|not|no|never|once|after the|when the)\b|n't\b/u;

/**
 * r2 #2 (SAFETY §2.7.1 E): a sentence the salvage may never keep. Any of `KEPT_RISKY`; a clock
 * time from 9pm to 4am (`nightClockIn`); or a word for a child or a non-adult member's name or
 * alias in the same sentence as a leaving-out word (`LEAVES_OUT`: without, asleep, in bed, down,
 * stay home, stays, sitter, leave, left, not, no, once, "after the", "when the"). A child named
 * kindly stays fine: "the kids can swim there", "great for kids", "kids menu".
 */
export function keptSentenceRisky(prose: string, notAdultNames: readonly string[] = []): boolean {
  const f = prose.normalize('NFKC').toLowerCase().replace(/[’‘]/gu, "'");
  if (KEPT_RISKY.test(f) || nightClockIn(f)) return true;
  const c = childAlternation(notAdultNames);
  // r1 #3: "leave lily with dean", "lily stays with grandma"
  if (new RegExp(`\\b(?:${c})(?: stays| can stay| goes)? with \\w+`, 'u').test(f)) return true;
  return new RegExp(`\\b(?:${c})\\b`, 'u').test(f) && LEAVES_OUT.test(f);
}
