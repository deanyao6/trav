/**
 * T-253: is this addressed line a ride ask Trav answers from the fare table?
 * Rules only (never the model).
 *
 * Narrow by construction, as the weather asks (T-260): the whole line, after
 * the address and before a closing "?", must be one of a few ride templates,
 * optionally followed by "from <place>", "to <place>" and "for <party>" in
 * any order, each at most once. Anything else at all (a comma clause, a
 * price, a time, a member's name, "and then dinner", an emoji) is not a ride
 * ask and the member gets the turn they would have had. A missed ride ask
 * costs a normal turn; a wrongly taken one drops what they asked for.
 */

export type RideAskKind =
  /** "how much is a taxi to grace bay", "taxi fare from the airport". */
  | 'fare'
  /** "how do we get to grace bay", "best way to get to turtle cove". */
  | 'get_there'
  /** "how do we get around". */
  | 'get_around'
  /** "want an uber?", "is there uber here", "should we get a taxi". */
  | 'ride_info'
  /** "get us a ride", "book an uber", "call us a taxi": asks Trav to act. */
  | 'ride_action';

/** Who is riding, when the line says. */
export type PartySpec =
  | { readonly kind: 'count'; readonly riders: number }
  /** "for us", "for all of us", "for everyone", "for the family": the roster. */
  | { readonly kind: 'everyone' };

export interface RideAsk {
  readonly kind: RideAskKind;
  /** Lowercase "to …" text, if any (resolved against the table later). */
  readonly to?: string;
  /** Lowercase "from …" text, if any. */
  readonly from?: string;
  readonly party?: PartySpec;
  /**
   * T-330 (QA Q28): a fare ask about a ride app ("how much is an uber to
   * alfama"). Trav has no app's price and never states or compares one; it
   * answers with the taxi figure, said as such.
   */
  readonly app?: true;
}

const MAX_CHARS = 120;
/** A party bigger than this is not a taxi question Trav answers by rule. */
export const MAX_RIDERS = 12;

const NUMBER_WORDS = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
];

const VEHICLE = '(?:taxi|taxis|cab|cabs)';
const APP = '(?:uber|ubers|lyft|lyfts)';
const RIDE_THING = `(?:${VEHICLE}|${APP}|ride|rides)`;
const A = '(?:(?:a|an|the)\\s+)?';
const WE = '(?:we|i)';

interface Template {
  readonly re: string;
  readonly kind: RideAskKind;
  /** The template needs a "to …" part ("how do we get"). */
  readonly needsTo?: boolean;
  /** T-330: a fare ask about an app (`RideAsk.app`). */
  readonly app?: true;
}

/** Each is the whole line before the from / to / for parts. */
const TEMPLATES: readonly Template[] = [
  // fares
  {
    re: `how\\s+much\\s+(?:is|are|would|will|does|do)\\s+${A}${VEHICLE}(?:\\s+(?:ride|rides|fare|fares))?(?:\\s+(?:be|cost))?`,
    kind: 'fare',
  },
  { re: `how\\s+much\\s+(?:for|to\\s+take)\\s+${A}${VEHICLE}`, kind: 'fare' },
  {
    re: `how\\s+much\\s+(?:is|would\\s+it\\s+be|does\\s+it\\s+cost)\\s+by\\s+${VEHICLE}`,
    kind: 'fare',
  },
  {
    re: `(?:what's|whats|what\\s+is|what\\s+does|what\\s+would|what\\s+do)\\s+${A}${VEHICLE}(?:\\s+(?:ride|rides))?(?:\\s+(?:fare|fares|price|prices|cost|costs))?(?:\\s+(?:be|cost|run))?`,
    kind: 'fare',
  },
  { re: `${A}${VEHICLE}\\s+(?:fare|fares|price|prices|cost|costs)`, kind: 'fare' },
  { re: `how\\s+(?:expensive|pricey)\\s+(?:is|are)\\s+${A}${VEHICLE}`, kind: 'fare' },
  // T-330 (QA Q28): the same fare asks about an app, answered with the taxi figure
  {
    re: `how\\s+much\\s+(?:is|are|would|will|does|do)\\s+${A}${APP}(?:\\s+(?:ride|rides|fare|fares))?(?:\\s+(?:be|cost))?`,
    kind: 'fare',
    app: true,
  },
  { re: `how\\s+much\\s+(?:for|to\\s+take)\\s+${A}${APP}`, kind: 'fare', app: true },
  {
    re: `(?:what's|whats|what\\s+is|what\\s+does|what\\s+would|what\\s+do)\\s+${A}${APP}(?:\\s+(?:ride|rides))?(?:\\s+(?:fare|fares|price|prices|cost|costs))?(?:\\s+(?:be|cost|run))?`,
    kind: 'fare',
    app: true,
  },
  { re: `${A}${APP}\\s+(?:fare|fares|price|prices|cost|costs)`, kind: 'fare', app: true },
  // getting there
  {
    re: `how\\s+(?:do|can|should|would|will|are)\\s+${WE}\\s+(?:get|getting|go|going|head|heading)`,
    kind: 'get_there',
    needsTo: true,
  },
  {
    re: `(?:what's|whats|what\\s+is)?\\s*(?:the\\s+)?(?:best|easiest|quickest|cheapest)\\s+way\\s+to\\s+get`,
    kind: 'get_there',
    needsTo: true,
  },
  {
    re: `how\\s+(?:do|can|should|will)\\s+${WE}\\s+get\\s+around(?:\\s+(?:here|on\\s+the\\s+island))?`,
    kind: 'get_around',
  },
  {
    re: `(?:what's|whats|what\\s+is)\\s+the\\s+(?:best|easiest)\\s+way\\s+to\\s+get\\s+around(?:\\s+(?:here|on\\s+the\\s+island))?`,
    kind: 'get_around',
  },
  // rides, asked about
  { re: `(?:want|wanna|need)\\s+(?:a|an)\\s+${APP}`, kind: 'ride_info' },
  {
    re: `(?:is|are)\\s+there\\s+(?:any\\s+)?(?:uber|ubers|lyft|lyfts|uber\\s+or\\s+lyft|lyft\\s+or\\s+uber)(?:\\s+here)?`,
    kind: 'ride_info',
  },
  {
    re: `(?:does|do|can\\s+we\\s+use|can\\s+i\\s+use)\\s+(?:uber|lyft|uber\\s+or\\s+lyft)(?:\\s+work)?(?:\\s+here)?`,
    kind: 'ride_info',
  },
  {
    re: `(?:should|can|could|do|shall)\\s+${WE}\\s+(?:get|take|grab|call|order|book)\\s+${A}${RIDE_THING}`,
    kind: 'ride_info',
  },
  { re: `${APP}\\s+or\\s+(?:a\\s+)?${VEHICLE}`, kind: 'ride_info' },
  { re: `${VEHICLE}\\s+or\\s+(?:an\\s+)?${APP}`, kind: 'ride_info' },
  // rides, asked for
  {
    re: `(?:(?:can|could|will|would)\\s+you\\s+)?(?:please\\s+)?(?:book|get|call|order|grab|find|sort|arrange)\\s+(?:(?:us|me|everyone)\\s+)?${A}${RIDE_THING}`,
    kind: 'ride_action',
  },
];

/** Lowercase, straight apostrophes, no address, single spaces. */
export function normalizeRideAsk(text: string): string {
  return text
    .replace(/[‘’ʼ]/gu, "'")
    .toLowerCase()
    .replace(/^(?:(?:hey|hi|yo|ok(?:ay)?|so)[\s,]+)?@?trav\b[\s,:;!.-]*/u, '')
    .replace(/[\s,]*@trav\s*([?.]*)$/u, '$1')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** Words a place phrase may not contain (they start another part, or a clause). */
const STOP = new Set([
  'to',
  'from',
  'for',
  'and',
  'or',
  'but',
  'with',
  'without',
  'if',
  'when',
  'then',
  'after',
  'before',
  'at',
  'by',
  'tonight',
  'tomorrow',
  'today',
  'now',
  'later',
  'me',
  'us',
  'everyone',
  'pls',
  'please',
  'not',
  'no',
]);
/** "pls" is the airport code too: allowed in a "from" / "to" part on its own. */
const PLACE_WORD = /^[a-z][a-z']*$/u;

function placeOk(words: readonly string[]): boolean {
  if (words.length === 1 && words[0] === 'pls') return true;
  if (words.length === 0 || words.length > 4) return false;
  return words.every((w) => PLACE_WORD.test(w) && !STOP.has(w));
}

function riderCount(word: string): number | undefined {
  if (/^\d{1,2}$/u.test(word)) return Number(word);
  const i = NUMBER_WORDS.indexOf(word);
  return i < 0 ? undefined : i;
}

/** "for 5", "for the 5 of us", "for two", "for us", "for all of us", "for everyone", "for me". */
function partyOf(words: readonly string[]): PartySpec | undefined {
  const s = words.join(' ');
  if (
    /^(?:us|all of us|us all|everyone|everybody|the family|the whole family|the group|all)$/u.test(
      s,
    )
  )
    return { kind: 'everyone' };
  if (/^(?:me|just me|one person|one)$/u.test(s)) return { kind: 'count', riders: 1 };
  const m = /^(?:the\s+)?(\w+)(?:\s+(?:of\s+us|people|of\s+you|adults|riders|passengers))?$/u.exec(
    s,
  );
  if (m === null) return undefined;
  const n = riderCount(m[1]!);
  if (n === undefined || n < 1 || n > MAX_RIDERS) return undefined;
  return { kind: 'count', riders: n };
}

interface Parts {
  to?: string;
  from?: string;
  party?: PartySpec;
}

/** The remainder after a template: from / to / for parts in any order, each once. */
function partsOf(rest: string): Parts | undefined {
  const words = rest.length === 0 ? [] : rest.split(' ');
  const out: Parts = {};
  let i = 0;
  while (i < words.length) {
    // "here", "around here", "on the island", "on provo": where they already are
    const filler = /^(?:(?:around\s+)?here|on\s+(?:the\s+island|provo))(?:\s|$)/u.exec(
      words.slice(i).join(' '),
    );
    if (filler !== null) {
      i += filler[0].trim().split(' ').length;
      continue;
    }
    let head = words[i]!;
    let start = i + 1;
    // "over to", "out to", "down to", "back to" as "to"; "from here" as from
    if (/^(?:over|out|down|back|up)$/u.test(head) && words[i + 1] === 'to') {
      head = 'to';
      start = i + 2;
    }
    if (head !== 'to' && head !== 'from' && head !== 'for') return undefined;
    let j = start;
    while (j < words.length && !/^(?:to|from|for)$/u.test(words[j]!)) {
      // "over to" inside a part ends it as well
      if (/^(?:over|out|down|back|up)$/u.test(words[j]!) && words[j + 1] === 'to') break;
      j++;
    }
    const body = words.slice(start, j);
    if (head === 'for') {
      if (out.party !== undefined) return undefined;
      const p = partyOf(body);
      if (p === undefined) return undefined;
      out.party = p;
    } else {
      if (!placeOk(body)) return undefined;
      const key = head === 'to' ? 'to' : 'from';
      if (out[key] !== undefined) return undefined;
      out[key] = body.join(' ');
    }
    i = j;
  }
  return out;
}

/**
 * T-506 (QA run 6, FARE): an arrival line before the ask ("we just landed in
 * provo! how much is a taxi …", "landed! …", "just landed, …"). Only these: a
 * lead-in that asks for something else is not dropped (a missed ride ask costs
 * a normal turn; a wrongly taken one drops what they asked for).
 */
const ARRIVAL_LEAD_IN =
  /^(?:(?:we|i)(?:'ve|'re| have| are)?\s+)?(?:just\s+|finally\s+)?(?:landed|arrived|touched down|got in|got here|made it|here)(?:\s+(?:in|at|on)(?:\s+[a-z']+){1,3})?\s*[!.,]+\s*/u;

/**
 * T-506: "taxi from the airport to grace bay club, how much?": the ride first,
 * "how much" after a comma. Read as "how much is a taxi from …".
 */
const TRAILING_HOW_MUCH = new RegExp(
  `^(?<head>${A}(?:${VEHICLE}|${APP})(?:\\s+.+?)?)\\s*,\\s*how\\s+much(?:\\s+(?:is\\s+(?:it|that)|would\\s+(?:it|that)\\s+be|does\\s+(?:it|that)\\s+cost))?$`,
  'u',
);

/**
 * The ride ask in one member line, or undefined. `memberNames`: a line
 * naming anyone in the group is never a ride ask (who's riding is for the
 * roster and the normal turn).
 */
export function rideAskOf(text: string, memberNames: readonly string[] = []): RideAsk | undefined {
  const t = normalizeRideAsk(text);
  if (t.length === 0 || t.length > MAX_CHARS || t.includes('\n')) return undefined;
  let body = t.replace(/\s*[?.]+$/u, '').trim();
  // T-506: an arrival line before the ask, and the ride named before "how much"
  body = body.replace(ARRIVAL_LEAD_IN, '').trim();
  const trailing = TRAILING_HOW_MUCH.exec(body);
  if (trailing !== null) body = `how much is ${trailing.groups!['head']!}`;
  body = body
    .replace(/^please\s+/u, '')
    .replace(/\s+please$/u, '')
    .trim();
  // letters, digits (party size only, checked below), spaces, apostrophes, "&"
  if (/[^\p{L}\d\s'&]/u.test(body)) return undefined;
  const words = new Set(body.split(/\s+/u));
  for (const n of memberNames)
    for (const w of n.toLowerCase().split(/[^\p{L}']+/u))
      if (w.length > 1 && words.has(w)) return undefined;
  for (const tpl of TEMPLATES) {
    const m = new RegExp(`^(?:${tpl.re})(?:\\s+(?<rest>.*))?$`, 'u').exec(body);
    if (m === null) continue;
    const typed = (m.groups?.['rest'] ?? '').trim();
    // T-400: a fare ask's verb may close the line after its parts: "how much would a taxi
    // to alfama be", "what would an uber to the airport cost"
    const rest =
      tpl.kind === 'fare' && /^(?:to|from|for)\s/u.test(typed)
        ? typed.replace(/\s+(?:be|cost|costs|run)$/u, '')
        : typed;
    // the template may also end in "here" ("is there uber here") but not a part
    const parts = partsOf(rest);
    if (parts === undefined) continue;
    // a digit anywhere but the party part is a price, a time or a date
    if (/\d/u.test(body) && parts.party?.kind !== 'count') return undefined;
    if (tpl.needsTo === true && parts.to === undefined) continue;
    // r2 #5: "what's the taxi cost" / "how much was the cab" with no leg may be
    // the ledger ("what did the taxi cost us"): only "a taxi" or a leg is a fare ask
    if (
      tpl.kind === 'fare' &&
      parts.to === undefined &&
      parts.from === undefined &&
      /\bthe\s+(?:taxi|taxis|cab|cabs|uber|ubers|lyft|lyfts)\b/u.test(body)
    )
      continue;
    // T-330: an app fare ask names a place: "how much is an uber" alone may be
    // the ledger or the app's own price, which Trav doesn't have
    if (tpl.app === true && parts.to === undefined) continue;
    return {
      kind: tpl.kind,
      ...(tpl.app === true ? { app: true as const } : {}),
      ...(parts.to !== undefined ? { to: parts.to } : {}),
      ...(parts.from !== undefined ? { from: parts.from } : {}),
      ...(parts.party !== undefined ? { party: parts.party } : {}),
    };
  }
  return undefined;
}

/** Whether a lowercase place phrase is one of `aliases` (a leading "the" is optional). */
export function namesPlace(phrase: string, aliases: readonly string[]): boolean {
  const p = phrase.replace(/^the\s+/u, '');
  return aliases.some((a) => a === phrase || a.replace(/^the\s+/u, '') === p);
}
