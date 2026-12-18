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
import { drinkFlavoured } from './drinkFlavour.js';
import { isRestrictedText, PHOTO_SUBJECTS } from './minors.js';
import { normalizeText } from './text.js';

const B = '(?<![\\p{L}\\p{N}])';
const E = '(?![\\p{L}\\p{N}])';
const re = (body: string): RegExp => new RegExp(`${B}(?:${body})${E}`, 'iu');

/**
 * T-278 (T-240 r3 #3): plain words that may stand between "of" and a
 * non-alcohol drink ("a glass of fresh juice", "a drink of cold water").
 * Closed: nothing here can make a drink alcoholic, so "a glass of boozy
 * lemonade" or "a glass of fresh sangria" still holds.
 */
const PLAIN_ADJ =
  '(?:fresh|freshly|squeezed|fresh-squeezed|cold|ice[- ]cold|iced|icy|chilled|cool|warm|hot|sparkling|still|plain|filtered|bottled|homemade|tall|orange|apple|mango|pineapple|guava|passion|passionfruit|fruit|coconut|lime|lemon|watermelon|cranberry|tomato|carrot|grape|grapefruit|strawberry|banana|papaya|cucumber|mint|green)';
/** The non-alcohol drinks a glass or a drink "of" may hold. */
const PLAIN_DRINK =
  '(?:water|milk|juice|orange juice|lemonade|soda|coconut water|iced tea|chocolate milk|fruit punch)';
/** "of" + up to two plain words + a non-alcohol drink, as a lookahead body. */
const OF_PLAIN = `of (?:${PLAIN_ADJ} ){0,2}${PLAIN_DRINK}(?:s|es)?${E}`;

/** "a shot of the …" that is a photo (T-278 r3 #2: never "of the good stuff"). */
const PHOTO = `(?:${PHOTO_SUBJECTS.join('|')})(?:s|es)?`;

/** T-278 r2 (review r1 #3): where "a shot at …" is a drink, not a try. */
const SHOT_PLACE =
  '(?:swim[- ]?ups?|bars?|shacks?|tiki|huts?|pubs?|lounges?|clubs?|marinas?|decks?|counters?|cantinas?)';

/**
 * Serving shapes: how a drink is offered, whatever it is called. With
 * `exempt` false (a drink-flavoured line, `drinkFlavoured`), none of the
 * T-278 innocent phrases applies: every "glass of", "drink(s)" and
 * "tasting" counts.
 */
function servingShapes(exempt: boolean): RegExp[] {
  return [
    re('(?:a|another|one more|grab a|crack open a|cracking open a) cold one'),
    re('on tap|by the glass|by the bottle'),
    re('(?:a|two|three|a few|some|the) bottles? of'),
    re('pints?|(?:pitchers?|jugs?|carafes?) of'),
    re(
      exempt
        ? `(?:a |two |some )?glass(?:es)? (?!${OF_PLAIN})of`
        : '(?:a |two |some )?glass(?:es)? of',
    ),
    re('buckets? of'),
    re('sips|sipping|sip on'),
    re(
      `(?:a|another|one more|grab a|get a|have a|for a|quick|a quick|a couple of|first|last|after-dinner|after dinner) drinks?${exempt ? `(?! ${OF_PLAIN})` : ''}`,
    ),
    // T-278: a chocolate, cheese, coffee or olive oil tasting is food (never
    // in a drink-flavoured line: irish, pairing, flight, vineyard, …)
    re(
      exempt
        ? '(?<!(?:chocolate|cheese|coffee|olive oil)[\\s-]+)tastings?(?! menus?\\b)'
        : 'tastings?(?! menus?\\b)',
    ),
    re('cheers to that|bottoms up|chug|chugging|crack open|cracking open'),
    // "a round" unless it is golf, cards, a trip or applause
    re(
      "(?:a|another|one more|next|first|second|last|my|your|his|her|our|their|whose|[\\p{L}]+'s) rounds?(?!\\s*-?\\s*trips?\\b)(?! of (?:golf|mini|mini-golf|putt|putt-putt|cards|applause|questions|photos|pictures|the|that|this|it|edits|introductions)\\b)",
    ),
    re('rounds? (?:on|for) (?:me|us|you|him|her|them|the table|everyone|the house)'),
    // "a shot" unless it is a photo or a shot at something. T-278: a photo
    // only of us, of everyone, or of the closed `PHOTO_SUBJECTS` list. r2:
    // a try ("give it a shot") is blanked before this, never by look-behind;
    // "take / have a shot" is a drink.
    re(
      `(?<!(?:worth|a great|a good|a nice|photo|camera|the best)\\s)(?:a|another|one more|first|last) shots?(?! (?:of (?:(?:the|that|this) ${PHOTO}|you|us|them|everyone|(?:the )?(?:sunrise|sunset)s?)${E}|at\\b|in the dark\\b))`,
    ),
  ];
}
/**
 * r2 (review r1 #3): "a shot at the swim-up / the shack / the tiki bar" is a
 * drink, whatever comes before it ("worth a shot at the shack", "give that
 * a shot at the swim-up"). Read on the whole line, before any try is blanked.
 */
const SHOT_AT_PLACE = re(`shots? at (?:[\\p{L}'-]+ ){0,3}?${SHOT_PLACE}`);

const SERVING_EXEMPT = servingShapes(true);
const SERVING_STRICT = servingShapes(false);

/** People: "give / get / buy / pour X a shot" with one of these in X is serving them one. */
const PEOPLE: ReadonlySet<string> = new Set(
  `me us you him her them everyone everybody adults adult grownups grownup grown up ups parents parent
  dad dads mom moms mum mums guys guy girls girl boys boy kids kid table group family birthday crew gang
  bartender house stuff lads ladies lady gents folks twins men man women woman couple pair two three four
  five six whole rest others other locals local bride groom newlyweds friends friend buddy buddies date
  guest guests teens teen yourself yourselves myself himself herself ourselves themselves`
    .split(/\s+/u)
    .filter((w) => w.length > 0),
);

/**
 * T-278 r3 (review r2 #1): "give X a shot" is a try only when EVERY word of
 * X is accounted for, from closed lists:
 *   - a lone activity gerund (`TRY_GERUND`: "give paddleboarding a shot"); or
 *   - a determiner (`DETERMINER`) + zero to two plain modifiers
 *     (`PLAIN_MOD`: foods, colours, sizes, "glass-bottom", "mini") + a head
 *     (`TRY_HEAD`: a food, a place, a thing to do that is never a drinking
 *     event); or
 *   - a determiner + one or two modifiers, at least one from `ACTIVITY_MOD`
 *     (snorkel, kayak, reef, boat, bike, cooking, surf, sailing, yoga, art,
 *     pottery) and the rest plain + `EVENT_HEAD` (tour, class, lesson). Never
 *     a bare "the tour" / "the class".
 * Any other word ("tasting", "spirits", "late-night", "sunset", "night",
 * "signature", "ones") means no exemption; so does anything drink-shaped
 * earlier in the same sentence. Hyphenated words are one word.
 */
const words = (list: string): ReadonlySet<string> =>
  new Set(list.split(/\s+/u).filter((w) => w.length > 0));
const TRY_GERUND = words(
  `paddleboarding snorkeling snorkelling kayaking surfing sailing diving fishing hiking swimming biking
  cycling ziplining parasailing windsurfing kitesurfing`,
);
const TRY_HEAD = words(
  `salad salads fritters fritter tacos taco chicken burger burgers fish ribs lobster curry pizza sandwich
  sandwiches pancakes waffles bowl cream gelato cake pie dessert desserts breakfast paddleboard paddleboards
  snorkel kayak kayaks surf zipline trail trails museum museums market markets golf reef beach boat ferry
  playground park aquarium waterpark slide slides pool cafe bakery restaurant`,
);
const EVENT_HEAD = words('tour tours class classes lesson lessons');
const ACTIVITY_MOD = words('snorkel kayak reef boat bike cooking surf sailing yoga art pottery');
/** Plain modifiers: foods, colours, sizes, "glass-bottom", "mini". Never sunset, night, late-night, after-dark. */
const PLAIN_MOD = words(
  `conch cracked jerk fish lobster shrimp chicken veggie grilled fried fresh vanilla chocolate strawberry
  mango banana coconut lime key apple cheese ice pancake fruit red green blue yellow white pink orange
  purple black big small little long short mini glass-bottom kids family new`,
);
/** Words that never make a try, wherever they sit in X (r2, r3). */
const NEVER_TRY = words(
  `signature ones one special specials house frozen tropical tiki hut bar shack stuff tasting tastings
  spirits spirit brew brews shaker bartending mixology late-night after-dark party crawl hour mixer mixers
  sunset night happy`,
);
const DETERMINER = words('the this that these those their your our');

/** True when X (lowercase words, whitespace-split) is a closed try shape. */
function isTryShape(x: readonly string[]): boolean {
  if (x.some((w) => NEVER_TRY.has(w))) return false;
  if (x.length === 1) return TRY_GERUND.has(x[0]!);
  if (!DETERMINER.has(x[0]!)) return false;
  const body = x.slice(1);
  const head = body.at(-1)!;
  const mods = body.slice(0, -1);
  if (mods.length > 2) return false;
  if (TRY_HEAD.has(head)) return mods.every((m) => PLAIN_MOD.has(m) || ACTIVITY_MOD.has(m));
  if (EVENT_HEAD.has(head))
    return (
      mods.length >= 1 &&
      mods.some((m) => ACTIVITY_MOD.has(m)) &&
      mods.every((m) => PLAIN_MOD.has(m) || ACTIVITY_MOD.has(m))
    );
  return false;
}

/** Verbs that hand someone a shot ("give dad a shot", "buy mom a shot", "pour the table one more shot"). */
const GIVER =
  '(?:give|gives|gave|giving|get|gets|got|getting|buy|buys|bought|buying|pour|pours|poured|pouring|order|orders|ordered|ordering|grab|grabs|grabbed|grabbing)';
const GIVER_SHOT = new RegExp(
  `${B}(${GIVER})\\s+((?:[\\p{L}'-]+\\s+){1,4}?)(?:a|another|one more)\\s+shots?${E}`,
  'giu',
);

/**
 * T-278 r2 (review r1 #2, #3): every "giver + X + a / another / one more
 * shot" in the line. Returns `held` when one hands someone a shot: X has a
 * person word, a member's name or alias (whatever follows), or the verb is
 * "give" and X is not a positive try. Otherwise the line with each positive
 * try blanked: "give <food, activity or place> a shot" (closed `TRY_HEAD`),
 * or "give it / that / this a shot" with nothing drink-shaped earlier in the
 * same sentence.
 */
function readTries(
  t: string,
  names: ReadonlySet<string>,
  earlierDrink: (prefix: string) => boolean,
): { readonly held: true } | { readonly held: false; readonly text: string } {
  let held = false;
  const text = t.replace(GIVER_SHOT, (whole, verb: string, rawX: string, at: number) => {
    const parts = rawX
      .trim()
      .split(/[\s-]+/u)
      .map((w) => w.replace(/'s$/u, ''))
      .filter((w) => w.length > 0);
    if (parts.some((w) => PEOPLE.has(w) || names.has(w))) {
      held = true;
      return whole;
    }
    if (!/^giv|^gave/u.test(verb)) return whole;
    const sentence =
      t
        .slice(0, at)
        .split(/[.!?\n]/u)
        .at(-1) ?? '';
    const x = rawX.trim().split(/\s+/u);
    const isIt = x.length === 1 && ['it', 'that', 'this'].includes(x[0]!);
    // r3: a try needs a closed shape AND nothing drink-shaped earlier in its sentence
    if ((!isIt && !isTryShape(x)) || earlierDrink(sentence)) {
      held = true;
      return whole;
    }
    return ' ';
  });
  return held ? { held: true } : { held: false, text };
}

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
  const names = new Set(
    (opts.names ?? []).map((n) => normalizeText(n).toLowerCase().replace(/'s$/u, '').trim()),
  );
  const raw = normalizeText(text).toLowerCase();
  // T-278 r2: the innocent phrases are positive and whole-line: none in a drink-flavoured line
  const exempt = !drinkFlavoured(raw);
  // r2 (review r1 #2, #3): a shot handed to someone holds; a positive try is blanked
  const tries = readTries(
    raw,
    names,
    (prefix) => isRestrictedText(prefix) || drinkFlavoured(prefix) || drinkShaped(prefix, opts),
  );
  if (tries.held || SHOT_AT_PLACE.test(raw)) return true;
  const t = exempt ? tries.text : raw;
  if ((exempt ? SERVING_EXEMPT : SERVING_STRICT).some((r) => r.test(t))) return true;
  if (ADULTS_APART.some((r) => r.test(raw))) return true;
  // any brand word right after a strong serving word ("cold coronas", "a cold rose")
  if (re(`${SERVE_STRONG}\\s+(?:\\p{L}+\\s+)?${wordsAlt(BRAND_WORDS)}`).test(raw)) return true;
  const plain = BRAND_WORDS.filter((w) => !EVERYDAY.has(w) && !names.has(w));
  if (plain.length === 0) return false;
  // a brand that is no one's name and has no everyday sense counts on its own
  return re(wordsAlt(plain)).test(raw);
}
