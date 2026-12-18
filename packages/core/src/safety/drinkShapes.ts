/**
 * T-240 (review round 3, flaw 2): drink offers a word list will always miss.
 *
 * `detectContentTags` reads words. A model-written suggestion can offer a
 * drink with none of them: "a cold one at the shack", "a round on dad",
 * "the real ones for the adults", "cold stellas". In a group with a minor
 * the agent tags a model-written place line or suggestion `alcohol` when
 * one of these shapes is in it, so the all-ages screen holds it and the
 * group gets the family answer instead (over-holding is the safe side).
 *
 * Only for MODEL-written text: code-written lines (the roster, the adults-
 * only routing lines) say "for the adults" on purpose and are fixed text.
 * Pure; no I/O.
 */
import { normalizeText } from './text.js';

const B = '(?<![\\p{L}\\p{N}])';
const E = '(?![\\p{L}\\p{N}])';
const re = (body: string): RegExp => new RegExp(`${B}(?:${body})${E}`, 'iu');

/** Serving shapes: how a drink is offered, whatever it is called. */
const SERVING: readonly RegExp[] = [
  re('(?:a|another|one more|grab a|crack open a|cracking open a) cold one'),
  re('on tap|by the glass|by the bottle'),
  re('(?:a|two|three|a few|some|the) bottles? of'),
  re('pints?|(?:pitchers?|jugs?|carafes?) of'),
  re(
    '(?:a |two |some )?glass(?:es)? of(?! (?:water|milk|juice|orange juice|lemonade|soda|coconut water|iced tea|chocolate milk)\\b)',
  ),
  re('buckets? of'),
  re('sips|sipping|sip on'),
  re(
    '(?:a|another|one more|grab a|get a|have a|for a|quick|a quick|a couple of|first|last|after-dinner|after dinner) drinks?',
  ),
  re('tastings?(?! menus?\\b)'),
  re('cheers to that|bottoms up|chug|chugging|crack open|cracking open'),
  // "a round" unless it is golf, cards, a trip or applause
  re(
    "(?:a|another|one more|next|first|second|last|my|your|his|her|our|their|whose|[\\p{L}]+'s) rounds?(?!\\s*-?\\s*trips?\\b)(?! of (?:golf|mini|mini-golf|putt|putt-putt|cards|applause|questions|photos|pictures|the|that|this|it|edits|introductions)\\b)",
  ),
  re('rounds? (?:on|for) (?:me|us|you|him|her|them|the table|everyone|the house)'),
  // "a shot" unless it is a photo, a try or a shot at something
  re(
    '(?<!(?:worth|give it|give that|gave it|giving it|have|had|take|took|taking|a great|a good|a nice|photo|camera|the best)\\s)(?:a|another|one more|first|last) shots?(?! (?:of (?:the|that|this|it|you|us|them|everyone|sunrise|sunset)|at|in the dark)\\b)',
  ),
];

/** Words that only point at a drink offer when served or chilled. */
const BRAND_WORDS: readonly string[] = [
  'stella',
  'corona',
  'presidente',
  'sherry',
  'rose',
  'modelo',
  'pacifico',
  'dos equis',
  'bud light',
  'budweiser',
  'coors',
  'miller lite',
  'michelob',
  'carib',
  'banks',
  "turk's head",
  'turks head',
  'medalla',
  'tecate',
  'peroni',
  'moretti',
  'carlsberg',
  'becks',
  'jameson',
  'jack daniels',
  "jack daniel's",
  'captain morgan',
  'malibu',
  'smirnoff',
  'patron',
  'casamigos',
  'don julio',
  'grey goose',
  "tito's",
  'mount gay',
  'appleton',
  'havana club',
];

/**
 * Brand words with an everyday sense (a flower, a customer, a place, a
 * surname): they count only after a strong serving word ("a cold rose"),
 * never bare and never after "a" or "two".
 */
const EVERYDAY: ReadonlySet<string> = new Set([
  'rose',
  'banks',
  'patron',
  'malibu',
  'appleton',
  'carib',
]);

/** Serving words strong enough for any brand word, a name or an everyday word included. */
const SERVE_STRONG =
  '(?:cold|ice[- ]cold|icy|frosty|chilled|pour|pouring|drink|drinking|sip|sipping|order|ordering|crack open|cracking open|bucket of|buckets of|round of|glass of|bottle of|bottles of)';
const escapeWord = (w: string): string =>
  w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
const wordsAlt = (ws: readonly string[]): string => `(?:${ws.map(escapeWord).join('|')})(?:s|es)?`;

/** Suggestion shapes that set a drink apart for the adults. */
const ADULTS_APART: readonly RegExp[] = [
  re(
    '(?:the )?(?:real|regular|normal|proper|grown[- ]?up|adult|strong|spiked|boozy|leaded|full[- ]strength) (?:ones?|version|versions|kind|stuff)',
  ),
  re('for the (?:adults|grown[- ]?ups|grownups|over[- ]?21s|over[- ]?18s)'),
  re(
    'adults? (?:drinks?|beverages?)|grown[- ]?up drinks?|the hard stuff|with a kick|a little kick|something stronger',
  ),
];

export interface DrinkShapeOptions {
  /**
   * Member display names and aliases. A brand word that is also someone's
   * name ("Stella", "Sherry", "Rose") counts only in a serving shape
   * ("a cold stella"), never on its own.
   */
  readonly names?: readonly string[];
}

/**
 * True when `text` offers a drink by shape rather than by a tagged word:
 * a serving shape, a beer/spirit brand next to a serving word or "cold",
 * a bare brand that is nobody's name, or a line that sets "the real ones"
 * apart "for the adults". Used on model-written lines in a group with a
 * minor; a hit holds the line (the family answer goes instead).
 */
export function drinkShaped(text: string, opts: DrinkShapeOptions = {}): boolean {
  const t = normalizeText(text).toLowerCase();
  if (SERVING.some((r) => r.test(t))) return true;
  if (ADULTS_APART.some((r) => r.test(t))) return true;
  // any brand word right after a strong serving word ("cold coronas", "a cold rose")
  if (re(`${SERVE_STRONG}\\s+(?:\\p{L}+\\s+)?${wordsAlt(BRAND_WORDS)}`).test(t)) return true;
  const names = new Set(
    (opts.names ?? []).map((n) => normalizeText(n).toLowerCase().replace(/'s$/u, '').trim()),
  );
  const plain = BRAND_WORDS.filter((w) => !EVERYDAY.has(w) && !names.has(w));
  if (plain.length === 0) return false;
  // a brand that is no one's name and has no everyday sense counts on its own
  return re(wordsAlt(plain)).test(t);
}
