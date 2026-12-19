/**
 * T-294 / T-365 (SAFETY §2.7.1 E): what is left of a reply once places were
 * dropped for a family group. A leaf module (no imports), read by the place
 * screen (`maps.ts` `screenPlaceKinds`), the sentence salvage
 * (`salvage.ts`, T-364) and the loop.
 *
 *  - an **opener** ends in a colon, or is a count opener ("for the two of
 *    you", "two good ones for you and Dad tonight", "a few spots near the
 *    hotel");
 *  - a **count opener** that counts places ("two good ones:", "three spots",
 *    "a couple of options") is only ever removed, never re-said: when the
 *    places kept no longer match its count, the line goes;
 *  - a **fragment** has no subject of its own: a distance or time ("about 5
 *    min by car"), a price ("$15 a head"), opening hours ("open till 9") or
 *    who it suits ("great for kids").
 */

/**
 * A count opener with no colon: "for the two of you", "two good ones for you
 * and Dad tonight", "a few spots near the hotel".
 */
export const COUNT_OPENER =
  /^(?:here (?:are|is|'s) |try )?(?:for (?:the (?:two|three|four|five|six|\d+) of you|you(?: and [\p{L}' ]+)?|both of you)|(?:two|three|four|a few|a couple(?: of)?|some|\d+) (?:good |great |nice |quiet |solid )?(?:ones?|spots?|places?|options?|picks?|ideas?)\b[^.!?]*)[.!]?$/iu;

/**
 * What is left of a reply is only an opener: every non-empty line ends in a
 * colon or is a count opener (T-294). Nothing at all counts too. Prose
 * ("about 15 min by taxi from the hotel.") is not.
 */
export function openerOnly(text: string): boolean {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  return lines.every((l) => /[:：]$/u.test(l) || COUNT_OPENER.test(l));
}

/** A line's list bullet or number ("- ", "• ", "1. ", "2) "). */
const BULLET = /^\s*(?:[-–—•*·]|\d{1,2}[.)])\s+/u;

const COUNT_WORDS: Readonly<Record<string, number>> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  both: 2,
  pair: 2,
  couple: 2,
};

/**
 * T-365: a line that opens with a count of PLACES ("two good ones:", "three
 * spots near the beach", "a couple of options", "here are 2 picks"). Its
 * count: an exact number, or `{ min: 2 }` for "a few" / "several" / "some".
 * Undefined for any other line, a count of people included ("for the two of
 * you", "the four of you").
 */
export function placeCountOpener(
  line: string,
): { readonly exact: number } | { readonly min: number } | undefined {
  const l = line.replace(BULLET, '').trim().toLowerCase();
  const m =
    /^(?:(?:so |ok |okay )?(?:here (?:are|is|'s) |there are |i(?:'ve| have) got |got |try (?:these |one of )?|my |our |the )?)(?:(\d{1,2}|one|two|three|four|five|six|seven|eight|both|a (?:couple|pair)(?: of)?|a few|several|some) )(?:(?:really |very |pretty )?[\p{L}'-]+ ){0,2}?(?:ones?|spots?|places?|options?|picks?|ideas?|choices?|restaurants?|cafes?|caf[ée]s?|beaches?|bets?|stops?|finds?)\b/u.exec(
      l,
    );
  if (m === null) return undefined;
  const word = (m[1] ?? '').replace(/^a /, '').replace(/ of$/, '');
  if (/^\d+$/.test(word)) return { exact: Number(word) };
  const n = COUNT_WORDS[word];
  if (n !== undefined) return { exact: n };
  return { min: 2 };
}

/** T-365: the opener's count no longer matches the places kept (removal only, never re-said). */
export function countOpenerStale(line: string, keptPlaces: number): boolean {
  const c = placeCountOpener(line);
  if (c === undefined) return false;
  if (keptPlaces === 0) return true;
  return 'exact' in c ? c.exact !== keptPlaces : keptPlaces < c.min;
}

/** A distance or travel time with nothing named: "about 5 min by car", "a 10 minute walk". */
const DISTANCE =
  /^(?:(?:it'?s |its )?(?:about|around|roughly|approx(?:imately)?\.?|~|under|over|less than|more than|just|only|maybe|like)\s*)?(?:an? |the )?(?:\d[\d.,]*|half an?|a (?:short|quick|few|couple(?: of)?)|one|two|three|four|five|ten|fifteen|twenty|thirty|forty)\b[^.!?]*?\b(?:min|mins|minutes?|hours?|hrs?|km|kms|kilometres?|kilometers?|miles?|mi|walk|drive|ride|stroll|by car|by taxi|by cab|on foot|away)\b/iu;
/** A price with nothing named: "$15 a head", "about $40 for the four of you". */
const PRICE =
  /^(?:(?:about|around|roughly|under|over|from|just|only|~)\s*)?(?:[$€£]\s?\d|\d[\d.,]*\s?(?:usd|eur|gbp|dollars?|euros?)\b|\${2,4}(?:\s|$))/iu;
/** Opening hours with nothing named: "open till 9", "opens at 8", "closed mondays". */
const HOURS = /^(?:open|opens|opening|closed|closes|closing)\b/iu;
/** Who it suits, with nothing named: "great for kids", "good with families". */
const SUITS =
  /^(?:(?:really|very|super|so)\s+)?(?:great|good|perfect|nice|fine|best|ideal|fun|lovely|easy)\s+(?:for|with)\b/iu;
/** A subject or a verb: the line says something of its own. */
const HAS_SUBJECT =
  /\b(?:is|are|was|were|has|have|had|serves|serve|does|do|gets|makes|offers|sits|looks)\b/iu;

/**
 * T-381: words that stand for places already named, together or by pronoun, in a subject
 * position (the line's start, or after a comma, a semicolon, a dash or and/but/so):
 * "both are lively tonight", "either works", "all three do live music", "they fill up after
 * 9", "these get busy", "those two are the liveliest", "each has a dance floor", "the first
 * one is quieter", "neither takes bookings", "go early, both fill up fast". Not "both of
 * you", "all of us", "each of you", "either way", "all day", "they say" (a saying).
 */
const PLACES_REFERENCE =
  /(?:^|[,;:–—]\s*|\s-\s|\b(?:and|but|so|though|plus)\s+)((?:both|either|neither|each)(?: (?:one|ones|of them|of those|of these|spot|spots|place|places))?|all (?:two|three|four|five|of them|of those|of these)|they|they're|theyre|they've|they'll|theyll|these|those|the (?:first|second|third|last|other|latter|former)(?: one| two| place| spot)?|(?:first|second|third|last|other) one)(?![\w'])(?! (?:of (?:you|us)|way|day|night long|ages|say|said|mean)\b)/iu;
/**
 * SC-51 r1 (T-381): plural references that stand for places wherever they are in the line:
 * "the two of them are lively", "the pair are lively", "one of them is lively", "love 'em
 * both", "any of those works", "both of them".
 */
const PLACES_REFERENCE_ANYWHERE =
  /(?:^|[^\w'])(?:the (?:two|three|four|five) of (?:them|those|these)|the pair|one of (?:them|those|these)|any of (?:them|those|these)|'?em both|them both|both of (?:them|those|these)|all of (?:them|those|these))(?![\w'])/iu;
/** "the first night", "the last day", "the other thing": an ordinal that is not a place. */
const ORDINAL_NOT_PLACE =
  /^the (?:first|second|third|last|other)\s+(?:night|day|morning|evening|time|week|weekend|round|thing|option)\b/iu;
/** A clause with a subject and a verb of its own ("the beach is calm"). */
const OWN_CLAUSE =
  /\b(?:is|are|was|were|has|have|had|serves|serve|does|gets|makes|offers|sits|looks|opens|closes)\b/iu;

/**
 * T-381 (SAFETY §2.7.1 E): after a place block was dropped, a prose line that stands for the
 * reply's places together or by pronoun ("both are lively tonight", "they fill up after 9",
 * "the first one is quieter", "go early, both fill up fast") with no place of its own.
 * `hasOwnPlace` says whether the line names a place that was kept: such a line still goes
 * ("aziza and da conch shack are both great with kids"). A line whose own subject comes first
 * ("the airport is 15 min away", "the beach is calm, they have umbrellas") never matches, and
 * neither do "both of you", "either way" or "the first night".
 */
export function refersToDroppedPlaces(
  line: string,
  hasOwnPlace: (line: string) => boolean = () => false,
): boolean {
  const l = line.replace(BULLET, '').trim().replace(/[’‘]/gu, "'").toLowerCase();
  if (l.length === 0) return false;
  if (PLACES_REFERENCE_ANYWHERE.test(l)) return !hasOwnPlace(line);
  const m = PLACES_REFERENCE.exec(l);
  if (m === null) return false;
  const from = l.slice(m.index).replace(/^[\s,;:–—-]*(?:(?:and|but|so|though|plus)\s+)?/u, '');
  if (ORDINAL_NOT_PLACE.test(from)) return false;
  // after a clause break: only when the clause before it has no subject of its own
  if (m.index > 0 && OWN_CLAUSE.test(l.slice(0, m.index))) return false;
  return !hasOwnPlace(line);
}

/**
 * T-365: a line with no subject of its own: a distance or travel time, a
 * price, opening hours, or who it suits. After a dropped place it belonged
 * to that place ("about 5 min by car" before or after a dropped bar's block).
 */
export function isSubjectlessFragment(line: string): boolean {
  const l = line
    .replace(BULLET, '')
    .trim()
    .replace(/[:：.!]+$/u, '')
    .trim();
  if (l.length === 0) return false;
  if (HAS_SUBJECT.test(l)) return false;
  return DISTANCE.test(l) || PRICE.test(l) || HOURS.test(l) || SUITS.test(l);
}
