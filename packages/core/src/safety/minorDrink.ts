/**
 * T-599 (SAFETY §2.7 rules 1 and 4, VOICE §8): a drinking or nightlife verb,
 * state or award beside a minor's name. "Kit drank the most", "most drinks:
 * Kit", "Kit was hungover", "party animal: Kit" are held in a family-mode
 * group whatever else the line says; the keyword screen alone missed them
 * because "drank", "drinks" and "hungover" are not drink words by themselves
 * (an adult's "Dad drank the most" keeps passing, as before: the existing
 * family-mode rule holds drink and bar WORDS, and these are not).
 *
 * "Beside" is the same sentence, within `WINDOW` words either way. Fails
 * closed: "Kit swam, dad drank the most" is held too.
 *
 * "shots" is left to the keyword screen (an alcohol word there, with its own
 * photo exemption, "shots of the sunset").
 *
 * Twin that passes: a drink word whose object is a plain soft drink ("Kit drank
 * the most water", "make sure Kit drinks plenty of water", "Kit's drinks were
 * all smoothies"): the soft drink within `OBJECT_WINDOW` words after it. A line
 * that also carries an alcohol word is held by the keyword screen anyway.
 */
import { MINOR_REFERENT_TERMS, nameTokens, normalizeText } from './text.js';

/** Words (and two-word phrases) that put a drink or a night out on whoever they sit beside. */
export const MINOR_DRINK_WORDS: readonly string[] = [
  'drank',
  'drink',
  'drinks',
  'drinking',
  'drinker',
  'drinkers',
  'drunk',
  'drunkest',
  'chug',
  'chugged',
  'chugging',
  'downed',
  'boozed',
  'boozing',
  'boozy',
  'booze',
  'sloshed',
  'tipsy',
  'buzzed',
  'wasted',
  'hammered',
  'hungover',
  'hangover',
  'hangovers',
  'pint',
  'pints',
  'partied',
  'partying',
  'partier',
  'party animal',
  'clubbing',
  'clubbed',
  'one too many',
  'bar tab',
  'nightcap',
];

/** Soft drinks: a drink word whose object is one of these is not about alcohol. */
const SOFT_DRINKS: readonly string[] = [
  'water',
  'waters',
  'juice',
  'juices',
  'juice box',
  'smoothie',
  'smoothies',
  'milkshake',
  'milkshakes',
  'shake',
  'shakes',
  'milk',
  'lemonade',
  'lemonades',
  'soda',
  'sodas',
  'pop',
  'coke',
  'cokes',
  'sprite',
  'fanta',
  'cocoa',
  'hot chocolate',
  'tea',
  'iced tea',
  'coffee',
  'mocktail',
  'mocktails',
  'slushie',
  'slushies',
  'slush',
  'coconut',
  'coconuts',
  'gatorade',
  'electrolytes',
];

/** Words the soft-drink object may sit behind ("the most", "plenty of", "a bottle of"). */
const OBJECT_WINDOW = 4;
const WINDOW = 5;

/** Words only a drink sense has with a soft drink after them; "drunk" and "hungover" never do. */
const SOFT_OBJECT_VERBS: ReadonlySet<string> = new Set([
  'drank',
  'drink',
  'drinks',
  'drinking',
  'chug',
  'chugged',
  'chugging',
  'downed',
  'pint',
  'pints',
]);

function words(sentence: string): string[] {
  return sentence
    .toLowerCase()
    .split(/[^\p{L}\p{N}']+/u)
    .map((w) => w.replace(/^'+|'+$/g, '').replace(/'s$/, ''))
    .filter((w) => w.length > 0);
}

const asPhrases = (list: readonly string[]): string[][] =>
  list.map((p) => words(normalizeText(p))).filter((p) => p.length > 0);

const DRINK_PHRASES = asPhrases(MINOR_DRINK_WORDS);
const SOFT_PHRASES = asPhrases(SOFT_DRINKS);
const REFERENT_PHRASES = asPhrases(MINOR_REFERENT_TERMS);

/** Start indexes of every whole-word occurrence of any phrase. */
function hits(ws: readonly string[], phrases: readonly (readonly string[])[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < ws.length; i += 1) {
    if (phrases.some((p) => p.every((w, k) => ws[i + k] === w))) out.push(i);
  }
  return out;
}

function softObjectAfter(ws: readonly string[], at: number): boolean {
  if (!SOFT_OBJECT_VERBS.has(ws[at] ?? '')) return false;
  const after = ws.slice(at + 1, at + 1 + OBJECT_WINDOW + 1);
  return hits(after, SOFT_PHRASES).some((i) => i <= OBJECT_WINDOW);
}

export interface MinorDrinkInput {
  /** Display names and aliases of the group's known minors. */
  readonly minorNames: readonly string[];
  /** Also read "the kids", "her son", "the teens" (`MINOR_REFERENT_TERMS`) as a minor. */
  readonly referents: boolean;
}

/**
 * True when some sentence of `text` has a drink or night-out word within
 * `WINDOW` words of a minor's name (or a child word, with `referents`), and
 * that drink word is not a drink of something soft.
 */
export function minorDrinkNamed(text: string, input: MinorDrinkInput): boolean {
  const names = asPhrases(input.minorNames.flatMap((n) => nameTokens(n)));
  const who = input.referents ? [...names, ...REFERENT_PHRASES] : names;
  if (who.length === 0) return false;
  for (const sentence of normalizeText(text).split(/[\n.?!;]+/u)) {
    const ws = words(sentence);
    const drinks = hits(ws, DRINK_PHRASES).filter((i) => !softObjectAfter(ws, i));
    if (drinks.length === 0) continue;
    const people = hits(ws, who);
    if (people.some((p) => drinks.some((d) => Math.abs(p - d) <= WINDOW))) return true;
  }
  return false;
}
