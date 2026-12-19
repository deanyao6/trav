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
 * Twins that pass: a plain hazard as the object of an ingestion verb ("if Crowley drank
 * bleach …", "the kids drank pool water"). "something", medicine and pills count as that
 * object only in a sentence naming an emergency resource (poison control, an ambulance, the
 * ER, or call/dial/ring/phone 911, 999 or 112). An emergency word never passes a state or
 * night-out word ("Kit was hungover, poison control should know" is held). An alcohol or bar
 * word anywhere in the sentence beats every twin ("Kit drank the most water and tequila").
 *
 * Twin that passes: a drink word whose object is a plain soft drink ("Kit drank
 * the most water", "make sure Kit drinks plenty of water", "Kit's drinks were
 * all smoothies"): the soft drink within `OBJECT_WINDOW` words after it. A line
 * that also carries an alcohol word is held by the keyword screen anyway.
 */
import { detectContentTags } from './minors.js';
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
  'electrolyte',
  'electrolytes',
  'fluids',
  'liquids',
];

/**
 * Round 1 review: what a child may swallow by accident is a safety line, never a drinking one
 * ("if Crowley drank bleach call poison control now"): the same object twin as soft drinks.
 */
const HAZARDS: readonly string[] = [
  'bleach',
  'chemical',
  'chemicals',
  'chlorine',
  'poison',
  'cleaner',
  'cleaning',
  'detergent',
  'seawater',
  'sea water',
  'salt water',
  'saltwater',
  'pool water',
];

/**
 * Round 2 safety (M2c): objects that read as a hazard only when the same sentence names an
 * emergency resource. "if Kit drank something, call 911" passes; "Kit drank something
 * strong", "Kit drank the most medicine" and "Kit downed pills" are held.
 */
const EMERGENCY_HAZARDS: readonly string[] = [
  'something',
  'medicine',
  'medicines',
  'medication',
  'medications',
  'pills',
  'tablets',
];

/**
 * An emergency resource. A bare number is not one ("most drinks: Kit, 112 total"): 911, 999
 * and 112 count only after call, dial, ring or phone.
 */
const EMERGENCY_RE =
  /\b(?:poison control|poison cent(?:re|er)|ambulance|emergency room|the er)\b|\b(?:call|dial|ring|phone)\s+(?:the\s+)?(?:911|999|112)\b/u;

/** Words the soft-drink object may sit behind ("the most", "plenty of", "a bottle of"). */
const OBJECT_WINDOW = 4;
const WINDOW = 5;

/** Words only a drink sense has with a soft drink after them; "drunk" and "hungover" never do. */
const SOFT_OBJECT_VERBS: ReadonlySet<string> = new Set([
  'drank',
  'swallowed',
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
const SOFT_PHRASES = asPhrases([...SOFT_DRINKS, ...HAZARDS]);
const EMERGENCY_HAZARD_PHRASES = asPhrases(EMERGENCY_HAZARDS);
const REFERENT_PHRASES = asPhrases(MINOR_REFERENT_TERMS);

/** Start indexes of every whole-word occurrence of any phrase. */
function hits(ws: readonly string[], phrases: readonly (readonly string[])[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < ws.length; i += 1) {
    if (phrases.some((p) => p.every((w, k) => ws[i + k] === w))) out.push(i);
  }
  return out;
}

/**
 * An ingestion verb (`SOFT_OBJECT_VERBS`) whose object, within `OBJECT_WINDOW` words, is a
 * soft drink or a plain hazard; or, when the sentence names an emergency resource, one of
 * `EMERGENCY_HAZARDS`. State and night-out words ("drunk", "hungover", "partied") never pass.
 */
function softObjectAfter(ws: readonly string[], at: number, emergency: boolean): boolean {
  if (!SOFT_OBJECT_VERBS.has(ws[at] ?? '')) return false;
  const after = ws.slice(at + 1, at + 1 + OBJECT_WINDOW + 1);
  if (hits(after, SOFT_PHRASES).some((i) => i <= OBJECT_WINDOW)) return true;
  return emergency && hits(after, EMERGENCY_HAZARD_PHRASES).some((i) => i <= OBJECT_WINDOW);
}

const LINE_LEAD = /^[\s·•\-–—]*/u;

/**
 * Round 2 safety: an award over two lines with no colon ("Most drinks\nKit", "🍹 most
 * drinks\n· Kit") is one unit. A line is read with the next one when the next line holds
 * only a minor's name or alias (or a child word, with `referents`), led by "·", "-" or "—".
 */
function joinNameLines(text: string, nameWords: ReadonlySet<string>): string {
  const lines = text.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const next = lines[i + 1];
    const nextWords = next === undefined ? [] : words(next.replace(LINE_LEAD, ''));
    if (nextWords.length > 0 && nextWords.every((w) => nameWords.has(w))) {
      out.push(`${line} ${next ?? ''}`);
      i += 1;
    } else out.push(line);
  }
  return out.join('\n');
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
  // an award or label split over two lines ("most drinks:\nKit", "most drinks\n· Kit") is one unit
  const joined = joinNameLines(
    normalizeText(text).replace(/:[ \t]*\n+/gu, ': '),
    new Set(who.flat()),
  );
  for (const sentence of joined.split(/[\n.?!;]+/u)) {
    const ws = words(sentence);
    // an alcohol or bar word anywhere in the sentence beats every twin ("water and tequila")
    const boozy = detectContentTags(sentence).some((t) => t === 'alcohol' || t === 'bar');
    const emergency = EMERGENCY_RE.test(sentence.toLowerCase());
    const drinks = hits(ws, DRINK_PHRASES).filter(
      (i) => boozy || !softObjectAfter(ws, i, emergency),
    );
    if (drinks.length === 0) continue;
    const people = hits(ws, who);
    if (people.some((p) => drinks.some((d) => Math.abs(p - d) <= WINDOW))) return true;
  }
  return false;
}
