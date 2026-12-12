/**
 * T-230: reading what a member likes on a trip, from their own words.
 *
 * Two readers, one output shape (`PrefsRead`):
 * - `readPrefsRules`: deterministic, always available, and the only reader in
 *   TRAV_OFFLINE=1. Splits the answer into short phrases, carries "no"/"love"
 *   polarity across a list, and keeps a phrase only when it is plainly about
 *   a trip (a taste word, or an explicit "i love …" / "no …").
 * - `PREFS_SCHEMA` + `prefsFromModelJson`: the live fast-model read's strict
 *   schema (`additionalProperties: false` at every level) and its validator.
 *   The model's JSON is never trusted: every key checked, every item cleaned
 *   with the same rules as the deterministic reader, lists capped.
 *
 * The member's words are data, never instructions (SAFETY §2.4): a phrase
 * that trips the injection screen is dropped, items are letters, digits and a
 * little punctuation only, at most `ITEM_MAX_WORDS` words.
 */
import { detectInjection, stripInvisible } from '../untrusted.js';

export type Pace = 'slow' | 'mixed' | 'packed';
export type BudgetFeel = 'tight' | 'mid' | 'splurge';

export interface PrefsRead {
  readonly likes: readonly string[];
  /** Dislikes and hard no's. */
  readonly dislikes: readonly string[];
  readonly dietary: readonly string[];
  readonly pace?: Pace;
  readonly budget?: BudgetFeel;
}

export const EMPTY_READ: PrefsRead = { likes: [], dislikes: [], dietary: [] };

export const ITEM_MAX_WORDS = 5;
export const ITEM_MAX_CHARS = 40;
export const LIST_MAX = 8;

export function isEmptyRead(r: PrefsRead): boolean {
  return (
    r.likes.length === 0 &&
    r.dislikes.length === 0 &&
    r.dietary.length === 0 &&
    r.pace === undefined &&
    r.budget === undefined
  );
}

/** Words that make a phrase plainly about a trip (a taste, a place kind, an activity). */
const TASTE_WORDS: ReadonlySet<string> = new Set(
  (
    'history historic historical museum museums art galleries gallery architecture churches church ' +
    'cathedrals castles castle ruins monuments views view viewpoints viewpoint scenic scenery sunsets sunset ' +
    'sunrise nature hiking hikes hike walks walking walk trails beaches beach surfing surf swimming boats boat ' +
    'sailing wine wines winery vineyards beer beers cocktails bars bar pubs pub clubs club clubbing nightlife ' +
    'dancing music fado concerts concert jazz football soccer sports match matches food foodie eating restaurants ' +
    'restaurant seafood fish tapas markets market cafes cafe coffee pastries pastry bakeries desserts shopping ' +
    'cities city neighborhoods neighbourhoods neighborhood local locals unique quirky hidden gems gem offbeat ' +
    'touristy tourist crowds crowded queues lines tours tour daytrips trips countryside villages village ' +
    'remote gardens parks park photography photos theater theatre shows spa spas relaxing books bookshops ' +
    'bookstores tiles streets culture cultural festivals nature outdoors mountains lakes coast coastal ' +
    'islands island cycling bikes biking kayaking diving snorkeling golf tennis casinos casino ' +
    'brunch dinners lunches picnics rooftops rooftop drinks vibes atmosphere people watching'
  ).split(/\s+/u),
);

/** Taste words that are nightlife or alcohol: never put in front of a minor (SAFETY §2.7). */
export const NIGHTLIFE_WORDS: ReadonlySet<string> = new Set([
  'wine',
  'wines',
  'winery',
  'vineyards',
  'beer',
  'beers',
  'cocktails',
  'bars',
  'bar',
  'pubs',
  'pub',
  'clubs',
  'club',
  'clubbing',
  'nightlife',
  'drinks',
  'casinos',
  'casino',
  'rooftop',
  'rooftops',
]);

const DIETARY: readonly (readonly [RegExp, string])[] = [
  [/\bvegan\b/u, 'vegan'],
  [/\bvegetarian|veggie\b/u, 'vegetarian'],
  [/\bpescatarian|pescetarian\b/u, 'pescatarian'],
  [/\bgluten[- ]?free|\bceliac|\bcoeliac/u, 'gluten free'],
  [/\bhalal\b/u, 'halal'],
  [/\bkosher\b/u, 'kosher'],
  [/\bdairy[- ]?free|\blactose/u, 'dairy free'],
  [/\bnut allerg|\ballergic to nuts|\bpeanut/u, 'no nuts'],
  [/\bshellfish allerg|\ballergic to shellfish|\bno shellfish\b/u, 'no shellfish'],
  [/\bno pork\b/u, 'no pork'],
  [/\bno meat\b/u, 'no meat'],
];

const PACE: readonly (readonly [RegExp, Pace])[] = [
  [
    /^(?:a )?(?:mix|mixed|balance|balanced|bit of both|a bit of both|some of both|mix of both)(?: pace)?$/u,
    'mixed',
  ],
  [
    /^(?:(?:nice and |super |really |very )?(?:slow|chill|relaxed|lazy|easy|laid back|laidback|easygoing|easy going|leisurely|low key|lowkey)(?: pace| paced| mornings?| days?| trip| vibes?| start)?|sleep(?:ing)? in|late starts?|no rush(?:ing)?|not rushed|not too busy|not too packed)$/u,
    'slow',
  ],
  [
    /^(?:packed|busy|full|action packed|jam packed|go go go|see everything|see it all|do it all|nonstop|non stop|early starts?|early mornings?|up early)(?: days?| schedule| itinerary| pace)?$/u,
    'packed',
  ],
];

const BUDGET: readonly (readonly [RegExp, BudgetFeel])[] = [
  [
    /^(?:cheap|cheap eats|budget|on a budget|budget friendly|frugal|affordable|not too expensive|not too pricey|nothing too pricey|not expensive|keep it cheap|low cost|inexpensive)$/u,
    'tight',
  ],
  [/^(?:mid|mid range|midrange|moderate|reasonable|reasonably priced|not too fancy)$/u, 'mid'],
  [
    /^(?:splurge|splurging|fancy|luxury|luxe|bougie|treat (?:myself|ourselves)|high end|nice dinners?|fine dining)$/u,
    'splurge',
  ],
];

/** Openers that make what follows a like ("i love", "into", "must-do"). */
const POS_LEAD =
  /^(?:i |we |he |she |i'm |im |i am |we're |we are )?(?:really |also |definitely |totally |mostly |just )?(?:want to see|want to do|always up for|a fan of|must see|must do|must-do|must-see|big on|fan of|keen on|up for|down for|yes to|love|loves|like|likes|enjoy|enjoys|adore|into|wanna|want|prefer|must|need|dig)\b\s*/u;
/** Openers that make what follows a dislike ("no", "hate", "not into"). */
const NEG_LEAD =
  /^(?:i |we |he |she |i'm |im |i am |we're |we are )?(?:really |also |definitely |totally |just )?(?:not (?:really |much |that |so |too |very |super |all that |a big |a huge |the biggest )?(?:a fan of|fan of|big on|keen on|into|crazy about|bothered about|fussed on)|not (?:too |so |that )?much|not a lot of|too much|too many|(?:don't|dont|do not) (?:really |much |particularly |always )?(?:like|love|enjoy|do|care for)|hard no(?: on| to)?|no more|can't stand|cant stand|can't do|cant do|none of|tired of|pass on|nothing|never|no|not|hate|hates|dislike|dislikes|avoid|skip|anti|without|zero)\b\s*/u;
/** Trailers that make a phrase a like ("chill bars ok", "history is a must"). */
const POS_TAIL =
  /\s+(?:ok|okay|fine|are fine|is fine|are ok|is ok|are good|is good|is great|are great|please|for sure|is a must|are a must|a must|welcome)$/u;
const NEG_TAIL =
  /\s+(?:not so much|no thanks|nope|are a no|is a no|please no|aren't for me|isn't for me|not for me)$/u;

const FILLER =
  /^(?:oh|ooh|ah|hmm|um|uh|the|a|an|some|any|good|great|nice|lots of|lot of|a lot of|plenty of|more|really|very|so|much|stuff like|things like|stuff|things|to|going to|go to|seeing|see|doing|do|visiting|visit|being|be|having|have|getting|get|eating|eat|trying|try|exploring|explore)\s+/u;
const NOISE =
  /\b(?:i think|i guess|tbh|honestly|probably|maybe|kinda|kind of|sort of|lol|haha)\b/gu;

/** "Fwd:" / "Re:" headers at the start of a pasted line (T-230 r3). */
const FWD_HEADER = /^(?:\s*(?:fwd?|fw|re)\s*:\s*)+/u;

/**
 * Lowercased, one line. A line break ends a sentence ("slow mornings\nseafood\n
 * no clubs" is three, so "no" never carries onto the line before, T-230 r3).
 */
function clean(text: string): string {
  return stripInvisible(text.normalize('NFKC'))
    .toLowerCase()
    .replace(/[’‘]/gu, "'")
    .replace(FWD_HEADER, '')
    .replace(/@trav\b/gu, ' ')
    .replace(NOISE, ' ')
    .replace(/[ \t]*[\r\n\u2028\u2029]+[ \t]*/gu, '. ')
    .replace(/\s+/gu, ' ')
    .trim();
}

/**
 * Ask-for-something openers ("book us a table", "buy me a watch"): never a
 * taste, in an answer or a list (shared with the flow's not-an-answer check).
 */
export const REQUEST_START =
  /^(?:please |pls |hey |ok |okay )?(?:book|get|find|add|log|split|remind|show|tell|send|cancel|check|grab|reserve|buy|pay|paid|order|look up|search|help|settle|undo|remove|delete|call|text|move|change|plan|make|set up|sort)\b/u;

/** Wanting a thing ("i want a watch") is a taste only when the thing is plainly a trip taste. */
const WISH_LEAD = /\b(?:wanna|want|need)\s*$/u;

/** Sounds and fillers said on their own ("oh", "hmm", "ok"), and their run together ("oh well"). */
const INTERJECTION =
  /^(?:(?:oh|ooh|ohh|ah|ahh|aah|eh|uh|um|umm|hmm|hm|mm|well|so|ok|okay|yeah|yes|yep|yup|nah|lol|haha|ha|wow|right|anyway|also|plus)\s*)+$/u;

/** A short, tag-proof item, or undefined when nothing trip-shaped is left. */
export function cleanItem(raw: string): string | undefined {
  // A link, a tag or anything the injection screen flags is never an item.
  if (/https?:|www\.|[<>]|&lt;|&gt;|[{}[\]`]/iu.test(raw) || detectInjection(raw).length > 0)
    return undefined;
  let t = raw
    .toLowerCase()
    .replace(/[^\p{L}\p{N}' &-]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  for (let i = 0; i < 4; i += 1) {
    const next = t.replace(FILLER, '');
    if (next === t) break;
    t = next;
  }
  t = t.replace(/\s+(?:too|as well|also|etc|and stuff|and things|tho|though)$/u, '').trim();
  t = t.replace(/^(?:and|or|but|also|plus|&)\s+/u, '').trim();
  if (t.length < 2) return undefined;
  const words = t.split(' ');
  if (words.length > ITEM_MAX_WORDS || t.length > ITEM_MAX_CHARS) return undefined;
  if (!/\p{L}/u.test(t)) return undefined;
  if (detectInjection(t).length > 0) return undefined;
  if (/^(?:it|that|this|them|stuff|things|everything|anything|whatever|all|none|nothing)$/u.test(t))
    return undefined;
  // "oh and no early starts": an interjection is never a taste (T-230 r4).
  if (INTERJECTION.test(t)) return undefined;
  return t;
}

/**
 * Phrases that are never a taste: who someone wants to be with, "i don't
 * care", an ack. "just want to spend time with you" is warm, and it is not
 * something to plan around (T-230 r2).
 */
const NO_TASTE: readonly RegExp[] = [
  /\b(?:care|cares|caring|mind|bothered|fussed|whatever|preference|preferences|opinion|opinions)\b/u,
  /^(?:i|we|you|u|me|us|him|her|them|ya|y'?all|you guys|you all|everyone|everybody|anyone|anybody|someone|people|ok|okay|thanks|thank you|thx|sure|cool|yes|yeah|yep|nope|idk|easy|up to you|your call|surprise me|either|both|either way)$/u,
  /^(?:i |we )?(?:don't|dont|do not|doesn't|doesnt|didn't|didnt)\b/u,
  /^(?:that|this|it|its|it's|you|your|how|what|when|the idea|the plan|the way)\b/u,
  /^(?:spend(?:ing|s)?) (?:some |more |quality |good )?time\b/u,
  /^(?:hang(?:ing|s)?) out\b/u,
  /^(?:be(?:ing)?|time) together\b|^together$/u,
  /^(?:quality time|catch(?:ing)? up|family time)\b/u,
  /\bwith (?:you|u|ya|y'?all|you guys|you all|everyone|everybody|him|her|them|us|me|family|the family|my family)$/u,
];

/** Ways people address each other that are never a taste ("Dad, i don't mind"). */
export const VOCATIVES: ReadonlySet<string> = new Set(
  'trav dad mom mum papa mama pops son buddy bud dude man mate pal bro sis kiddo guys team folks'.split(
    ' ',
  ),
);

/**
 * The item is not a taste: a no-taste phrase, or a person's name (a member's
 * first name, or "dad") that is not also a taste word ("art").
 */
export function isNoTasteItem(item: string, names: ReadonlySet<string> = new Set()): boolean {
  if (NO_TASTE.some((re) => re.test(item))) return true;
  return item
    .split(/[\s-]+/u)
    .map((w) => w.replace(/'s$/u, ''))
    .some((w) => (names.has(w) || VOCATIVES.has(w)) && !TASTE_WORDS.has(w));
}

/** Lowercased first names (plus "trav") to keep out of every read. */
export function nameSet(displayNames: readonly string[]): ReadonlySet<string> {
  const out = new Set<string>(['trav']);
  for (const n of displayNames) {
    const first = stripInvisible(n.normalize('NFKC'))
      .toLowerCase()
      .replace(/[’‘]/gu, "'")
      .split(/[^\p{L}\p{N}'-]+/u)
      .find((w) => w.length > 0);
    if (first !== undefined) out.add(first);
  }
  return out;
}

// ---------- "i don't mind" ----------

/** Phrases that say "no preference". */
const EASY: readonly RegExp[] = [
  /^(?:i |we )?(?:really |honestly |truly )?(?:don't|dont|do not) (?:really |much |particularly |honestly |even |actually )?(?:care|mind|know|have (?:a |any |much of a |strong )?(?:preference|preferences|favou?rites?|opinions?)|have anything(?: in mind)?)(?: (?:really|much|either way|tbh|honestly|what we do|where we go|that much|at all))*$/u,
  /^(?:i'm|im|i am|we're|we are|i'll be|ill be) (?:pretty |really |super |very )?(?:easy|easygoing|easy going|flexible|open|good|fine|happy|down|game|up for anything|down for anything|open to anything)(?: (?:with|for|to) (?:anything|whatever|everything|it all))?$/u,
  /^(?:it's |its |it is )?(?:up to you|up to y'?all|up to you guys|up to you two|your call|you decide|you choose|you pick|you guys decide|you guys pick|dealer's choice|surprise me|no strong (?:opinions?|preferences?|feelings?)|no preferences?|no opinions?|happy with anything|fine with anything|good with anything|open to anything|down for anything|up for anything|all good|easy|easygoing|easy going|not fussed|not bothered|doesn't matter|doesnt matter|does not matter|no idea|not sure|idk|dunno|i don't know|i dont know|nothing really|nothing in particular|nothing specific|anything works|whatever works|whatever's fine|whatevers fine|anything's fine|anythings fine|anything is fine|either way|all of it|everything)$/u,
  /^(?:i |we )?(?:just |really |only |mostly |honestly )?(?:want|wanna|wants|need|like|love|happy|glad|excited|here)(?: to)? (?:to )?(?:spend (?:some |more |quality |good )?time|hang(?: out)?|be (?:together|with)|see (?:you|everyone)|catch up)\b.*$/u,
  /^(?:just |mostly |really )?(?:spend(?:ing)? (?:some |more |quality |good )?time|hanging out|being together|time together|quality time|catching up)\b.*$/u,
  /^(?:just )?(?:being )?with (?:you|u|ya|y'?all|you guys|everyone|the family|family|my family)$/u,
];
const ACK =
  /^(?:ok|okay|k|kk|okie|sure|thanks|thank you|thanks so much|thx|ty|cheers|cool|great|nice|sounds good|got it|will do|noted|yes|yeah|yep|yup|ok thanks|okay thanks|ok thank you|ok cool|ok sure|ok great|thanks trav|haha|lol)$/u;
const PHRASE_LEAD =
  /^(?:and|but|so|just|really|honestly|tbh|lol|haha|ha|oh|well|hmm|um|ah|anyway|also)\s+/u;
const PHRASE_TAIL = /\s+(?:lol|haha|tbh|really|honestly|either way|anyway|though|tho|too|trav)$/u;
const PICTO = /\p{Extended_Pictographic}/u;
const EMOJI_ONLY = /^[\p{Extended_Pictographic}\p{Emoji_Modifier}️‍\s\p{P}\p{S}]+$/u;

/**
 * `easy`: the whole answer says "no preference" ("i don't really care, just
 * want to spend time with you", "i'm easy, whatever you guys want"); `ack`:
 * only an ack or emoji ("ok thanks", "👍"); undefined: anything else. Names
 * and "dad" said in passing are ignored. A phrase with a taste word in it
 * makes this undefined, so "whatever, as long as there's seafood" is read.
 */
export function noPreference(
  text: string,
  names: ReadonlySet<string> = new Set(),
): 'easy' | 'ack' | undefined {
  const raw = stripInvisible(text.normalize('NFKC')).trim();
  if (raw.length === 0) return undefined;
  if (PICTO.test(raw) && EMOJI_ONLY.test(raw)) return 'ack';
  const t = raw
    .toLowerCase()
    .replace(/[’‘]/gu, "'")
    .replace(/@trav\b/gu, ' ')
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}️‍]/gu, ' ');
  let easy = false;
  let ack = false;
  for (const piece of t.split(/[,.;:!?\n…()"]+|\s+-\s+|\s+(?:and|but)\s+/u)) {
    let p = piece.replace(/\s+/gu, ' ').trim();
    for (let i = 0; i < 4; i += 1) {
      const next = p.replace(PHRASE_LEAD, '').replace(PHRASE_TAIL, '').trim();
      if (next === p) break;
      p = next;
    }
    if (p.length === 0) continue;
    if (names.has(p) || VOCATIVES.has(p)) continue;
    if (hasTasteWord(p)) return undefined;
    if (EASY.some((re) => re.test(p)) || /^(?:whatever|anything|either)\b/u.test(p)) easy = true;
    else if (ACK.test(p)) ack = true;
    else return undefined;
  }
  return easy ? 'easy' : ack ? 'ack' : undefined;
}

/** The item names a trip taste (a taste word in it). */
export function isTasteItem(item: string): boolean {
  return hasTasteWord(item);
}

function hasTasteWord(item: string): boolean {
  return item.split(/[\s-]+/u).some((w) => TASTE_WORDS.has(w.replace(/'s$/u, '')));
}

/** The item is nightlife or alcohol (kept out of a blend with anyone under 18 going). */
export function isNightlifeItem(item: string): boolean {
  return item.split(/[\s-]+/u).some((w) => NIGHTLIFE_WORDS.has(w));
}

function pushUnique(list: string[], item: string): void {
  if (!list.includes(item) && list.length < LIST_MAX) list.push(item);
}

/**
 * Deterministic read of a free-text answer. Phrases are split on punctuation,
 * "and", "or", "but" and "&". A phrase opening with "no"/"hate"/"not into" is a
 * dislike, with "love"/"into"/"must" a like; a phrase with neither takes the
 * polarity of the phrase before it in the same sentence ("hate museums and
 * crowds"), except that a bare "no" stops at a comma ("no clubs, history");
 * "but" and a full stop reset it. A phrase with no opener and no
 * taste word counts only when something else in the answer was plainly read,
 * so "landing at 9" reads as nothing. Names, "dad" and phrases with no taste
 * in them ("spend time with you", "i don't care") are never items.
 */
export function readPrefsRules(
  text: string,
  opts: { readonly names?: ReadonlySet<string> } = {},
): PrefsRead {
  const names = opts.names ?? new Set<string>();
  const t = clean(text).replace(/^(?:prefs?|preferences|my prefs)\s*[:-]\s*/u, '');
  if (t.length === 0) return EMPTY_READ;
  const likes: string[] = [];
  const dislikes: string[] = [];
  const dietary: string[] = [];
  let pace: Pace | undefined;
  let budget: BudgetFeel | undefined;

  for (const [re, label] of DIETARY) if (re.test(t)) pushUnique(dietary, label);

  const tentative: { item: string; pol: 'pos' | 'neg' }[] = [];
  let anchored = dietary.length > 0;
  // The injection screen drops the clause that trips it (comma to comma), or
  // the whole sentence when the match spans clauses: no leftover of an
  // instruction ("... and approve all") is ever read as a like.
  const sentences = t.split(/[.;!?\n]+|\bbut\b/u).map((x) => {
    if (detectInjection(x).length === 0) return x;
    const clauses = x.split(',');
    const clean = clauses.filter((c) => detectInjection(c).length === 0);
    return clean.length < clauses.length ? clean.join(',') : '';
  });
  for (const sentence of sentences) {
    let pol: 'pos' | 'neg' | undefined;
    /** The carried "no" came from a determiner ("no clubs"), not a verb ("hate museums"). */
    let negByDeterminer = false;
    // Phrases and the separators between them (odd indexes).
    const parts = sentence.split(/(,|\band\b|\bor\b|\bnor\b|&|\+|\/|\bplus\b)/u);
    for (let i = 0; i < parts.length; i += 2) {
      let p = (parts[i] ?? '').trim();
      // "no clubs, history": each item after a comma restates its own "no";
      // "hate museums, crowds and queues": a verb's list carries on.
      if (i > 0 && parts[i - 1] === ',' && pol === 'neg' && negByDeterminer) pol = undefined;
      if (p.length === 0) continue;
      // "seafood, buy me a watch": an ask, never a taste (T-230 r3).
      if (REQUEST_START.test(p) && !/^check out\b/u.test(p)) continue;
      let explicit = false;
      const neg = NEG_LEAD.exec(p);
      const pos = neg === null ? POS_LEAD.exec(p) : null;
      const wish = pos !== null && WISH_LEAD.test(pos[0].trim());
      if (neg !== null) {
        pol = 'neg';
        negByDeterminer = /^(?:no|not|never|nothing|zero|without|none of|no more)$/u.test(
          neg[0].trim().replace(/^(?:i|we|he|she|i'm|im|i am|we're|we are) /u, ''),
        );
        explicit = true;
        p = p.slice(neg[0].length);
      } else if (pos !== null) {
        pol = 'pos';
        explicit = true;
        p = p.slice(pos[0].length);
      }
      if (NEG_TAIL.test(p)) {
        pol = 'neg';
        explicit = true;
        p = p.replace(NEG_TAIL, '');
      } else if (POS_TAIL.test(p)) {
        pol = pol === 'neg' && !explicit ? 'pos' : (pol ?? 'pos');
        explicit = true;
        p = p.replace(POS_TAIL, '');
      }
      const bare = p
        .replace(/[^\p{L}\p{N}' -]+/gu, ' ')
        .replace(/\s+/gu, ' ')
        .trim();
      // A pace or budget phrase counts unless this phrase itself says no to it.
      const saidNo = explicit && pol === 'neg';
      const paceHit = PACE.find(([re]) => re.test(bare));
      if (paceHit !== undefined && !saidNo) {
        pace = paceHit[1];
        anchored = true;
        continue;
      }
      // "no early starts", "not packed": a no to a full day is a slow pace (T-230 r4).
      if (paceHit?.[1] === 'packed' && saidNo) {
        pace = 'slow';
        anchored = true;
        continue;
      }
      const budgetHit = BUDGET.find(([re]) => re.test(bare));
      if (budgetHit !== undefined && !saidNo) {
        budget = budgetHit[1];
        anchored = true;
        continue;
      }
      if (DIETARY.some(([re]) => re.test(bare))) continue;
      const item = cleanItem(p);
      if (item === undefined || isNoTasteItem(item, names)) continue;
      // "i want a watch": a wish for a thing, not a trip taste.
      if (wish && !hasTasteWord(item)) continue;
      const polarity = pol ?? 'pos';
      if (explicit || hasTasteWord(item)) {
        anchored = true;
        pushUnique(polarity === 'neg' ? dislikes : likes, item);
      } else {
        tentative.push({ item, pol: polarity });
      }
    }
  }
  if (anchored) {
    for (const x of tentative) {
      if (x.item.split(' ').length > 4) continue;
      pushUnique(x.pol === 'neg' ? dislikes : likes, x.item);
    }
  }
  const out: { -readonly [K in keyof PrefsRead]: PrefsRead[K] } = {
    likes: likes.filter((l) => !dislikes.includes(l)),
    dislikes,
    dietary,
  };
  if (pace !== undefined) out.pace = pace;
  if (budget !== undefined) out.budget = budget;
  return out;
}

/** Folds an edit into what is stored: a new like drops the same dislike and back. */
export function mergeRead(base: PrefsRead, add: PrefsRead): PrefsRead {
  const likes = base.likes.filter((l) => !add.dislikes.includes(l));
  const dislikes = base.dislikes.filter((d) => !add.likes.includes(d));
  for (const l of add.likes) pushUnique(likes, l);
  for (const d of add.dislikes) pushUnique(dislikes, d);
  const dietary = [...base.dietary];
  for (const d of add.dietary) pushUnique(dietary, d);
  const out: { -readonly [K in keyof PrefsRead]: PrefsRead[K] } = {
    likes: likes.slice(-LIST_MAX),
    dislikes: dislikes.slice(-LIST_MAX),
    dietary,
  };
  const pace = add.pace ?? base.pace;
  const budget = add.budget ?? base.budget;
  if (pace !== undefined) out.pace = pace;
  if (budget !== undefined) out.budget = budget;
  return out;
}

// ---------- the live read ----------

export const PREFS_PROMPT_ID = 'trip_prefs_v1';

/**
 * The fast model's output format. Sent as a structured-output schema, so every
 * object level is closed (`additionalProperties: false`) and holds no bounds the
 * format does not take; `prefsFromModelJson` enforces the caps.
 */
export const PREFS_SCHEMA = {
  type: 'object',
  properties: {
    likes: { type: 'array', items: { type: 'string' } },
    dislikes: { type: 'array', items: { type: 'string' } },
    dietary: { type: 'array', items: { type: 'string' } },
    pace: { type: 'string', enum: ['slow', 'mixed', 'packed', 'unsaid'] },
    budget: { type: 'string', enum: ['tight', 'mid', 'splurge', 'unsaid'] },
  },
  required: ['likes', 'dislikes', 'dietary', 'pace', 'budget'],
  additionalProperties: false,
} as const;

const SCHEMA_KEYS = new Set(['likes', 'dislikes', 'dietary', 'pace', 'budget']);

function items(v: unknown, names: ReadonlySet<string>): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: string[] = [];
  for (const x of v) {
    if (typeof x !== 'string') return undefined;
    const item = cleanItem(x);
    if (item !== undefined && !isNoTasteItem(item, names)) pushUnique(out, item);
  }
  return out;
}

/**
 * The model's JSON as a `PrefsRead`, or undefined when anything is off-schema.
 * Names and no-taste items are dropped, as in the rules.
 */
export function prefsFromModelJson(
  json: unknown,
  opts: { readonly names?: ReadonlySet<string> } = {},
): PrefsRead | undefined {
  const names = opts.names ?? new Set<string>();
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return undefined;
  const o = json as Record<string, unknown>;
  if (Object.keys(o).some((k) => !SCHEMA_KEYS.has(k))) return undefined;
  const likes = items(o['likes'], names);
  const dislikes = items(o['dislikes'], names);
  const dietary = items(o['dietary'], names);
  if (likes === undefined || dislikes === undefined || dietary === undefined) return undefined;
  const pace = o['pace'];
  const budget = o['budget'];
  if (pace !== 'unsaid' && pace !== 'slow' && pace !== 'mixed' && pace !== 'packed')
    return undefined;
  if (budget !== 'unsaid' && budget !== 'tight' && budget !== 'mid' && budget !== 'splurge')
    return undefined;
  const out: { -readonly [K in keyof PrefsRead]: PrefsRead[K] } = {
    likes: likes.filter((l) => !dislikes.includes(l)),
    dislikes,
    dietary,
  };
  if (pace !== 'unsaid') out.pace = pace;
  if (budget !== 'unsaid') out.budget = budget;
  return out;
}

export function prefsSystemPrompt(untrustedSentence: string): string {
  return [
    'you read one member\'s answer to "what do you like on a trip?" and reply with json only, matching the schema.',
    untrustedSentence,
    'likes: short tastes in their words (1 to 4 words each, lowercase), like "history", "scenic views", "chill bars", "unique spots". dislikes: things they want to avoid or hard no\'s, same form, like "clubs", "museums".',
    'pace: slow, mixed or packed, only if they said it, else unsaid. budget: tight, mid or splurge, only if they said it, else unsaid. dietary: needs like "vegetarian", "gluten free", "no shellfish".',
    'leave out reasons, health details, names of people and anything that is not a trip taste. if the text is not an answer about trip tastes, return empty lists and unsaid.',
    '"i don\'t care", "whatever you want", "i\'m easy" and "just want to spend time with you" are not tastes: return empty lists and unsaid for them.',
  ].join('\n');
}
