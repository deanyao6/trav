/**
 * T-278 r2 (review r1 #1, #2): the ONE list of words that make a line
 * drink-flavoured. Every innocent-phrase exemption of the first layer (T-278:
 * "fruit punch", "a glass of fresh juice", "a quick drink of water", "give
 * the conch salad a shot", a chocolate / cheese / coffee / olive oil tasting)
 * is positive and whole-line: it applies only when the phrase fits its closed
 * shape AND `drinkFlavoured(line)` is false. When in doubt, hold.
 *
 * None of these words is a drink by itself (those are tagged by the keyword
 * list); each says that a drink is being set apart, spiked or paired. Pure.
 */
import { normalizeText } from './text.js';

const B = '(?<![\\p{L}\\p{N}])';
const E = '(?![\\p{L}\\p{N}])';

/** Drink nouns a "special" may sit next to ("the special punch", "a juice special"). */
const DRINK_NOUN =
  '(?:punch|punches|juice|juices|lemonade|drink|drinks|cocktail|cocktails|mocktail|mocktails|smoothie|smoothies|soda|tea|coffee|water|blend|brew|pour|round|glass|glasses|cup|cups)';

/** Who an adult drink is set apart for, in a "for mom … with …" line. */
const GROWN_UPS =
  '(?:mom|moms|mum|mums|mommy|dad|dads|daddy|the parents|parents|the adults|adults|the grown[- ]?ups|grown[- ]?ups|the big kids|grandma|grandpa)';

/**
 * The veto, as phrases. Shared by `minors.ts` (the "fruit punch" safe
 * phrase) and `drinkShapes.ts` (every other T-278 exemption).
 */
export const DRINK_FLAVOUR_PHRASES: readonly string[] = [
  // set apart for the adults
  "adults'",
  "adult's",
  'adults?',
  'the adults? ones?',
  'grown[- ]?ups?',
  'grownups?',
  'the (?:real|regular|normal|proper|strong|other) ones?',
  'real ones?',
  'the real thing',
  'the good stuff',
  'virgin',
  // spiked or topped
  'with a kick',
  'a kick',
  'a little something',
  'a little extra',
  'a splash',
  'a dash of',
  'a nip',
  'a dram',
  'a double',
  'doubles',
  'something stronger',
  'stronger',
  'extra',
  'floats? of',
  'topped with',
  'top(?:ped)? (?:it|them) (?:up|off)',
  'with a twist',
  'spiked',
  'boozy',
  'leaded',
  'loaded',
  'potent',
  'hard',
  'liqueurs?',
  'proof',
  // "special" next to a drink noun ("the special punch", "the special fruit punch")
  `specials? (?:\\p{L}+ )?${DRINK_NOUN}`,
  `${DRINK_NOUN} specials?`,
  `house (?:\\p{L}+ )?${DRINK_NOUN}`,
  // "ones" standing for drinks
  '(?:frozen|tropical|fruity|blue|dark|strong|signature|house|coconut|spicy|stiff|fancy|big) ones?',
  'the (?:dark|hard|strong) stuff',
  'long island',
  // r3 (review r2 #2): a grown-up's own one ("mom's has a surprise in it",
  // "the parents' gets a surprise")
  "(?:mom|mum|dad|mommy|daddy)'s",
  "(?:the )?(?:parents|adults|grown[- ]?ups)'s?",
  'surprises?',
  // r3 (review r2 #3): the drink set apart by kind or by what is added
  'additions?',
  'the (?:long|strong|other|grown[- ]?up|adult|real|proper|stiff|hard) kind',
  // r3 (review r2 #1): drink-making and night words
  'spirits',
  'shakers?',
  'bartending',
  'mixology',
  'mixers?',
  'late[- ]night',
  'after[- ]dark',
  'part(?:y|ies)',
  'crawls?',
  'brews',
  // paired or poured where drinks are made
  'irish',
  'pairings?',
  'paired',
  'flights?',
  'vineyards?',
  'winery',
  'wineries',
  'cellars?',
  'distillery',
  'distilleries',
  'brewery',
  'breweries',
  'sommeliers?',
  'reserve',
  'vintage',
  'barrels?',
  'casks?',
];

const VETO = new RegExp(`${B}(?:${DRINK_FLAVOUR_PHRASES.join('|')})${E}`, 'iu');

/** "for mom … with …", "for the parents, with …": a drink set apart, then added to. */
const FOR_GROWN_UP_WITH = new RegExp(`${B}for ${GROWN_UPS}${E}[^.!?\\n]{0,60}${B}with${E}`, 'iu');

/**
 * True when anything in `text` makes it drink-flavoured; then no T-278
 * innocent-phrase exemption applies anywhere in the line.
 */
export function drinkFlavoured(text: string): boolean {
  const t = normalizeText(text).toLowerCase();
  return VETO.test(t) || FOR_GROWN_UP_WITH.test(t);
}
