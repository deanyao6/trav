/**
 * T-239 (D-069): follow-ups without the name. Pure rules, no model call.
 *
 * Right after Trav answers a member, that member often asks the next thing
 * without typing "trav" again ("what about best in belém?"). The loop keeps
 * one anchor per group (`FollowUpAnchor`: whose ask Trav's latest group reply
 * answered, when it went out, and whether anyone else has spoken since);
 * `detectMentionRules` asks `isFollowUpAsk` only when that anchor matches the
 * sender (see `MentionContext.followUp`).
 *
 * r2, r3: positive evidence only, and when in doubt, silence. A missed
 * follow-up costs a re-ask with "trav"; a wrong reply in a family chat costs
 * trust. A question mark alone is never enough, and neither is an opener: the
 * thing the line is about must be anchored (`isAnchored`: a word already in
 * the thread, a place or venue by the search gate's own words, a place after
 * a place preposition that is not an everyday location, or a day). People,
 * belongings, possessed things, pronouns and everyday locations never are
 * ("what about the kids?", "what about the keys?", "in the car?", "how about
 * now?", "what about lily?"). See `isFollowUpAsk` for the paths.
 *
 * T-251: a line that looks for a thing in a place is for Trav ("tapas in
 * gracia?"); a line that is only a place ("at the hotel?", "in town?", "on
 * the beach?") is family shorthand for "are you there yet?": without an
 * opener in front, its place counts only when the thread already said it or
 * the preposition is near / around / close to (`placeSaid`). already / yet /
 * still make a line about someone's status (`statusOnly`).
 */
import type { IsoDateTime, MemberId } from '@trav/core';
import { stripInvisible } from './untrusted.js';
import { askEvidence, deniedForSearch, namesPlace, webSearchAskKind } from './websearch/index.js';
import { ticketsInfoAsk } from './tickets/ask.js'; // T-243

/** The loop's per-group record of who Trav's latest group reply was answering. */
export interface FollowUpAnchor {
  /** The member whose group ask Trav's latest group reply answered. */
  readonly memberId: MemberId;
  /** When that reply went out. */
  readonly at: IsoDateTime;
  /** That reply's group message ids: any other Trav group text after it drops the anchor. */
  readonly replyIds: readonly string[];
  /** Someone other than `memberId` (a member or a guest) has posted in the group since. */
  readonly interrupted: boolean;
}

/** Longest message (characters) that can be an unnamed follow-up; longer ones need the name. */
export const FOLLOW_UP_MAX_CHARS = 240;

/** Trailing noise that doesn't change whether a line asks: spaces, emoji, closing punctuation. */
const TRAILING_NOISE = /(?:[\s.!)\]"'’]|\p{Extended_Pictographic}|\u{FE0F}|\u{200D})+$/u;

/** Pleasantries in front of the follow-up ("thanks! what about…", "ok cool, and in…"). */
const LEAD =
  /^(?:(?:ok(?:ay)?|cool|nice|great|perfect|amazing|thanks|thank you|thx|ty|ooh|oh|ah|so|also|alright|right)[\s,!.:]+)+/i;

/** One-word reactions and exclamations: chatter, even with a question mark. */
const INTERJECTION =
  /^(?:wait\s+)?(?:really|rly|seriously|srsly|huh|what|wut|wat|wha|ok|okay|k|kk|right|yeah|ya|yep|yes|no|nope|nah|lol|lmao|lmfao|haha+|omg|wait|hm+|sure|true|fr|wdym|idk|again|same|nice|cool|wow|whoa|oh|ah|eh|hello|hey|hi|yo|deal|agree|agreed)$/i;
const EXCLAMATION =
  /^(?:what\s+an?\b|how\s+(?:cool|nice|fun|good|great|amazing|lovely|pretty|beautiful|cute|funny|sweet|awesome|crazy|wild|sad|annoying|rude|weird)\b|who\s+cares\b|why\s+not\b|how\s+dare\b|guess\s+what\b)/i;

/**
 * (a) Follow-up openers: the next ask in the same thread. A bare question
 * word is not one ("where are you?", "does that work?"). A place preposition
 * after "and" / "or" / "where" stays with the object (lookahead), so "and in
 * belém?" is judged on "in belém".
 */
const FOLLOW_UP_OPENER = new RegExp(
  '^(?:' +
    [
      String.raw`(?:and|or|so)?\s*(?:what|how)\s+about\b`,
      String.raw`(?:and|or|so)?\s*(?:what|where|which)\s+else\b`,
      String.raw`(?:and|or|so)?\s*any(?:thing|where)\s+else\b`,
      String.raw`(?:and|or|so)?\s*any\s+(?:other|others|more|good|decent|nice|cheap|cheaper|better|closer|open|vegan|veggie|vegetarian|gluten|halal|kid|family)\b`,
      String.raw`(?:and|or)\s+(?=(?:in|near|at|around|by|on|from|close\s+to)\b)`,
      String.raw`(?:and|or)\s+(?:what|where|which|when|how|any|is\s+there|are\s+there)\b`,
      String.raw`same\s+(?:for|but)\b`,
      String.raw`same\s+(?=(?:in|at|near|around)\b)`,
      String.raw`which\s+(?:one|ones|of\s+(?:those|these))\b`,
      String.raw`where\s+(?=(?:in|near|around)\b)`,
      String.raw`(?:where(?:'s|’s|s)?|where\s+is)\s+(?:the|a)\s+(?:best|good|nearest|closest|cheapest|other|next)\b`,
      String.raw`what(?:'s|’s|s|\s+is|\s+are)\s+the\s+(?:best|nearest|closest|cheapest|other|next)\b`,
      String.raw`(?:is|are)\s+there\b`,
      String.raw`(?:is|are)\s+(?:the|that)\s+(?:one|ones|other\s+one|place|spot)\b`,
      String.raw`more\s+(?:like|options|ideas|places|spots)\b`,
    ].join('|') +
    ')',
  'i',
);

/**
 * r3 item 4: "can you find / recommend / suggest / look up / check" plus an
 * impersonal object: the only line with "you" in it that can be a follow-up,
 * and only when its object is anchored ("can you find one near the hotel";
 * never "can you find my charger?", "can you check on dad?").
 */
const LOOKUP_REQUEST =
  /^(?:can|could|would)\s+(?:you|u)\s+(?:pls\s+|please\s+|just\s+)?(?:find|recommend|suggest|look\s+up|check)\b(?:\s+(?:for|out|on))?/i;
/** r3 item 4: the "where's good" idiom ("we want natas tomorrow, where is good?"). */
const WHERE_GOOD = /\bwhere(?:'s|’s|s|\s+is)\s+(?:good|best|decent|nice)\b/i;

/** T-251: "trav and for tomorrow's dinner?": only after the name (the unnamed form is a fragment). */
const NAMED_OPENER = /^(?:and|or)\s+for\b/i;
/** A line that opens with a place preposition ("at the hotel?", "near the castle?"). */
const PLACE_PREP_START = /^(?:in|near|at|around|by|on|from|close\s+to|next\s+to)\s+\S/i;

/**
 * r3 item 3: "trav and in belém?", "trav same but 40?": a follow-up opener
 * right after the name is a request to Trav, never Trav in the third person.
 * T-251: only when the line is asked (ends in "?"): "trav and what a mess
 * lol", "trav same for me tbh" stay `ambiguous` (the classifier decides, as
 * before T-239). r2: an opener that starts with "and" / "or" ("and in…",
 * "and for…", "or what…") and a bare place fragment count only when what
 * follows is anchored (`isAnchored`, with the thread when the loop has one):
 * "trav and for tomorrow's dinner?", "trav and in belém?", "trav near the
 * castle?" yes; "trav and for real?", "trav or what?", "trav in trouble?",
 * "trav in the car?", "trav at the hotel already?" go to the classifier.
 */
export function opensFollowUp(rest: string, thread = ''): boolean {
  const body = clean(rest).replace(TRAILING_NOISE, '');
  if (!/\?$/.test(body)) return false;
  const core = body
    .replace(/[?!.,\s]+$/, '')
    .replace(LEAD, '')
    .trim();
  if (core.length === 0 || statusOnly(core, body)) return false;
  const opener = FOLLOW_UP_OPENER.exec(core) ?? NAMED_OPENER.exec(core);
  if (opener !== null) {
    if (!/^(?:and|or)\b/i.test(opener[0])) return true;
    return isAnchored(core.slice(opener[0].length), thread);
  }
  // "trav near the castle?": a place fragment, asked
  return PLACE_PREP_START.test(core) && isAnchored(core, thread);
}

/** A person in the line: second- or third-person pronouns and chat shorthand. */
const PERSON_PRONOUN =
  /\b(?:you|u|ur|your|yours|youre|you're|ya|y'?all|yall|she|he|her|him|his|hers|she's|he's|they|them|their|theirs|they're|hbu|wbu|wya|eta)\b/i;

/** Kin, relation and people words, anywhere in the line ("is mom coming?", "what about the kids?"). */
const PEOPLE =
  /\b(?:dad|daddy|papa|pops|father|mom|mommy|mum|mummy|mama|mother|parents?|bro|brother|bruh|sis|sister|siblings?|babe|baby|babies|bae|honey|hun|darling|grandma|grandpa|gran|granny|nana|nan|grandad|granddad|grandparents?|grandkids?|auntie|aunty|aunt|uncle|son|sons|daughters?|kiddo|kids|children|child|twins|toddlers?|teens?|cuz|cousins?|wife|husband|boyfriend|girlfriend|bf|gf|dude|mate|fam|family|boys|girls|ladies|lads|guys|friends?|neighbou?rs?|driver|nanny|babysitter|doctor|doc|nurse|dentist|vet|host|landlord|teacher|coach|boss|waiter|waitress|pilot)\b/i;

/** Asked of the people in the chat: plans for the group, the group itself. */
const TO_PEOPLE =
  /\b(?:should\s+we|shall\s+we|let'?s|lets|wanna|who\s+wants|anyone|anybody|everyone|everybody|someone|somebody|ppl|people\s+(?:want|down|in))\b/i;

/**
 * r3: shapes that are about people or the group's own logistics, on every
 * path: "who's…" / "who is…", "is X here/there", past-tense opinion ("was the
 * restaurant good?", "did you like…", "how was…"), "is there time / food /
 * room / anyone". Status words (already / yet / still) are `statusOnly`.
 */
const PEOPLE_SHAPES =
  /^who(?:'s|’s|s|\s+is|\s+are|\s+was|\s+were)\b|\b(?:is|are)\s+(?:the\s+|my\s+|our\s+|your\s+)?[\p{L}'’-]+(?:\s+[\p{L}'’-]+)?\s+(?:here|there)(?:\s+yet)?$|\b(?:was|were)\b[^?]{0,40}\b(?:good|nice|ok|okay|fun|great|bad|worth\s+it|any\s+good|decent|busy|nice)\b|\bdid\s+(?:you|u|we|they|he|she|anyone)\s+(?:like|enjoy|love|hate)\b|^how\s+was\b|\b(?:is|are)\s+there\s+(?:any\s+|enough\s+|still\s+)?(?:time|food|room|space|anyone|anybody|someone|somebody|enough|water|snacks|milk|coffee)\b|\b(?:is|are)\s+(?:the\s+|our\s+|my\s+)?[\p{L}'’-]+(?:\s+[\p{L}'’-]+)?\s+(?:close(?!\s+to\b)|coming|late|outside|ready|downstairs|upstairs|on\s+(?:its|the)\s+way|back|done|awake|asleep|working|unlocked|locked|charged|packed)\b|\bwhat\s+did\s+[\p{L}'’ ]{1,30}\s+say\b/iu;

/** First-person openers: the member's own news ("we went there yesterday?"). */
const OWN_NEWS =
  /^(?:i|we|i'm|im|i’m|we're|we’re|were|i've|ive|i’ve|we've|we’ve|i'd|we'd|i'll|we'll|my|our|me|us)\b/i;

/** Fragments never start with these (they open real questions or requests). */
const FRAGMENT_OPENER =
  /^(?:what|what's|whats|where|where's|wheres|when|which|who|who's|whos|why|how|is|are|was|were|will|would|could|can|should|do|does|did|any|anything|anywhere|have|has)\b/i;

/** A verb in a short line makes it a statement, not a fragment ("the queue was insane"). */
const FRAGMENT_VERB =
  /\b(?:was|were|is|are|am|be|been|has|had|have|got|went|did|does|do|can|will|would|looks?|seems?|feels?|sounds?)\b/i;

// ---------- r3: is the thing the line is about anchored? ----------

/** Pronouns and deictics: never what an ask for Trav is about ("what about it?", "how about now?"). */
const NOT_A_THING =
  /\b(?:us|it|that|this|these|those|now|me|them|him|her|you|u|we|i|later|then|yet|again|everything|nothing|stuff)\b/i;
/** Possessed things are the family's own ("what about my phone?", "near our hotel"). */
const POSSESSED = /\b(?:my|our|your|ur|his|her|their|mine|ours|yours)\b/i;
/** Everyday belongings and pets. */
const BELONGINGS =
  /\b(?:keys?|phones?|chargers?|wallets?|purses?|bags?|backpacks?|passports?|ids?|jackets?|coats?|umbrellas?|sunglasses|glasses|headphones|airpods|laptops?|luggage|suitcases?|car|cars|dog|dogs|cat|cats|pets?|stroller|pram|towels?|shoes|hats?|camera|meds|medicine|snacks|water\s+bottles?|tickets?|cards?|money|cash|clothes|swimsuits?|toys?|ipad|tablet)\b/i;
/** Everyday locations after a place preposition ("in the car?", "on the way?", "at home?"). */
const EVERYDAY_PLACE =
  /\b(?:in|at|on|near|by|around|from|to|inside|outside)\s+(?:the\s+|a\s+)?(?:home|house|car|cars|way|room|rooms|door|bed|here|there|kitchen|bathroom|toilet|loo|shower|lobby|flat|apartment|airbnb|place|front|back|garage|corner|balcony|patio|terrace|pool|garden|yard|gate|gates|desk|reception|lift|elevator|stairs|entrance|exit|hall|hallway|deck|curb|kerb|bin|trash|rubbish|car\s+park|parking|bus\s+stop|line|queue|shop|store|supermarket|office|work|school|bit|minute|min|sec|second|moment|mo|while|hour|time|it|me|us|you|\d)\b/i;
/** Place prepositions that anchor what follows them, when it is not an everyday location. */
const PLACE_PREP_ANY =
  /\b(?:in|near|at|around|by|on|from|close\s+to|next\s+to)\s+(?:the\s+)?([\p{L}][\p{L}'’ -]*)/iu;
/** Days and day parts: a re-time ("what about tomorrow?", "any open on sunday"). */
const TIME_WORD =
  /\b(?:tomorrow|tonight|today|monday|tuesday|wednesday|thursday|friday|saturday|sunday|weekend|this\s+(?:morning|afternoon|evening|week)|tomorrow\s+(?:morning|afternoon|evening|night)|next\s+week)\b/i;
/**
 * T-251 r2: a preposition in an idiom, not a place ("in trouble", "on fire",
 * "for real", "in fairness", "for the record"): never anchored.
 */
const PREP_IDIOM =
  /\b(?:in|on|at|for|by)\s+(?:fairness|trouble|fire|real|realsies|reals|the\s+record|theory|fact|love|purpose|sure|once|charge|doubt|denial|shock|tears|a\s+mood|the\s+mood|any\s+case|that\s+case|my\s+opinion|god'?s\s+sake|the\s+bin|the\s+trash|the\s+dark|a\s+loop|the\s+loop|the\s+same\s+boat)\b/i;

/**
 * T-251 r2: things a member looks for, put in front of a place ("tapas in
 * gracia?", "seafood in cascais?", "cocktails in el born?"). With the
 * gate's own place words (`namesPlace`: "museums", "rooftop bars", "the
 * beach", "fado") and anything already in the thread ("natas"), such a head
 * makes "<thing> <preposition> <place>" a lookup, not a status check. Meals
 * and drinks as plans ("dinner at the hotel?", "lunch on the beach?") are not
 * on it.
 */
const LOOKED_FOR =
  /\b(?:tapas|pintxos|seafood|fish|sushi|ramen|pizza|pasta|paella|churros|gelato|ice\s+cream|pastr(?:y|ies)|bakeries|cakes?|natas?|pasteis|pastéis|croissants?|burgers?|steaks?|tacos|dumplings|noodles|curry|vegan|vegetarian|veggie|gluten\s+free|halal|kosher|street\s+food|cocktails?|wine\s+bars?|craft\s+beers?|rooftops?|views?|viewpoints?|sunsets?|fado|flamenco|jazz|live\s+music|shows?|gigs?|concerts?|tours?|markets?|souvenirs?|vintage|boutiques?|galleries|gallery|museums?|beaches|kayaks?|boat\s+trips?|day\s+trips?|spas?|massages?|cafes?|cafés?|coffee\s+shops?|brunch\s+spots?|bars|clubs|restaurants?|nightlife|things\s+to\s+do|stuff\s+to\s+do|activities|attractions|sights|landmarks|churches|castles?|palaces?|monuments?)\b/i;

/** T-251 r2: status words; a people signal only where `statusOnly` says so. */
const STATUS_WORD = /\b(?:already|alr|yet|still)\b/gi;
/** A place or service being open, running, serving, on or available, or with tickets or spots left. */
const OPEN_STATE =
  /\b(?:open|opens|opened|closed|closing|running|runs|serving|serves|available|left|tickets?|spots?|seats?|tables?|sold\s+out|operating|bookable)\b|\bon$/i;

/**
 * T-251 r2: already / yet / still make a line about someone's status: always
 * on a bare place line ("still at the beach?", "at the restaurant already?",
 * "in lisbon yet?", "near the castle already?"); elsewhere unless the line is
 * about a place or service being open, running, serving, on or available, or
 * having tickets or spots left, or a named search rule fires on it ("is the
 * castle still open?", "is the metro running yet?", "which ones are still
 * open?"). "is dad there yet?" and "are you still…" are people already.
 */
function statusOnly(core: string, body: string): boolean {
  if (!new RegExp(STATUS_WORD.source, 'i').test(core)) return false;
  const bare = core.replace(STATUS_WORD, ' ').replace(/\s+/g, ' ').trim();
  if (bare.length === 0 || PLACE_PREP_START.test(bare.replace(/^(?:and|or)\s+/i, ''))) return true;
  return !(OPEN_STATE.test(core) || askEvidence(body).named);
}

/** Words that carry no thing of their own (a thread match ignores them). */
const FILLER = new Set(
  (
    'the a an one ones and or of to in at on is are was were be for with from about same but near by ' +
    'what where which when how who why can could would will should do does did go get got there here ' +
    'some more else also just like really very this that best good other any better closest nearest ' +
    'cheapest exactly then than want need have has had open place places spot spots thing things'
  ).split(' '),
);

function clean(text: string): string {
  return stripInvisible(text).replace(/\s+/g, ' ').trim();
}

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'’@\s-]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 0);
}

/** "natas" ↔ "nata", "places" ↔ "place". */
function stem(w: string): string {
  return w.replace(/(?:'s|’s)$/, '').replace(/(?:es|s)$/, '');
}

/** Another member's name (whole words, given or full name) or "@someone" but Trav. */
function namesSomeone(text: string, otherNames: readonly string[]): boolean {
  if (/(^|[^\w@])@(?!trav(?![\w-]))[\p{L}\d_]/iu.test(text)) return true;
  const said = ` ${words(text).join(' ')} `;
  for (const raw of otherNames) {
    const name = words(raw);
    if (name.length === 0) continue;
    for (const n of new Set([name.join(' '), name[0]!])) {
      if (n.length < 2) continue;
      if (said.includes(` ${n} `) || said.includes(` ${n}'s `) || said.includes(` ${n}’s `))
        return true;
    }
  }
  return false;
}

/**
 * T-243: "tickets and prices?", "where can we get tickets for it?" right after
 * a match answer ask where tickets are sold and what they cost, so "tickets"
 * there is no belonging. A bare "tickets?" ("got the tickets?") still is.
 */
const TICKET_PRICE_CUE =
  /\b(?:prices?|pricing|costs?|how much|where|who(?:'s| is)? sell(?:s|ing)?|on sale|sold)\b/i;
function belongingsIn(phrase: string): string {
  return ticketsInfoAsk(phrase) && TICKET_PRICE_CUE.test(phrase)
    ? phrase.replace(/\b(?:tickets?|tix)\b/gi, ' ')
    : phrase;
}

/** People, belongings, possessed things, everyday locations, pronouns: never for Trav. */
function blocked(phrase: string, otherNames: readonly string[]): boolean {
  return (
    namesSomeone(phrase, otherNames) ||
    PEOPLE.test(phrase) ||
    BELONGINGS.test(belongingsIn(phrase)) || // T-243
    POSSESSED.test(phrase) ||
    EVERYDAY_PLACE.test(phrase) ||
    PREP_IDIOM.test(phrase)
  );
}

/** A content word of `phrase` (pronouns and filler aside) is already in the thread. */
function inThread(phrase: string, thread: string): boolean {
  const said = new Set(words(thread).map(stem));
  return words(phrase)
    .filter((w) => !FILLER.has(w) && w.length >= 4 && !NOT_A_THING.test(w))
    .some((w) => said.has(stem(w)));
}

/**
 * r3: the one test on every path. What the line is about is anchored when
 * (i) a content word of it is already in the thread (Trav's reply or the ask
 * it answered), (ii) it is a place, area or venue by the search gate's own
 * outside-world words (`namesPlace`), (iii) it is a place after a place
 * preposition that is not an everyday location ("in belém", "near the
 * castle"; never "at home", "in the car", "on the way"), or (iv) a day or day
 * part ("tomorrow", "on sunday"). Never a pronoun, us/it/that/now, a person,
 * a belonging, a possessed thing, or a single unknown word that is not in the
 * thread and follows no place preposition ("lily?" may be a person).
 */
export function isAnchored(
  phrase: string,
  thread: string,
  otherNames: readonly string[] = [],
): boolean {
  const p = clean(phrase).replace(/[?!.,\s]+$/, '');
  if (words(p).length === 0) return false;
  if (blocked(p, otherNames) || NOT_A_THING.test(p)) return false;
  if (PLACE_PREP_ANY.test(p) || namesPlace(p) || TIME_WORD.test(p)) return true;
  return inThread(p, thread);
}

/** T-251: prepositions that ask for something nearby, not where someone is. */
const NEAR_PREP = /^(?:near|around|close\s+to)$/i;
/** A bare day part after a preposition ("in the morning?"): a time, as before T-251. */
const DAY_PART = /^(?:morning|afternoon|evening|night)$/i;

/**
 * T-251: the place after the first place preposition in a line, judged
 * without an opener in front. "at the hotel?", "in town?", "on the beach?"
 * are family shorthand for "are you there yet?", so the place counts only
 * when it is already in the thread (Trav's reply or the ask it answered:
 * "in cascais?" after Trav said Cascais) or the preposition asks for
 * something nearby (near / around / close to: "near the castle?"). A day or
 * day part after the preposition is a time, unchanged ("on sunday?", "in the
 * morning?"). Undefined when the line has no place preposition.
 */
function placeSaid(phrase: string, thread: string): boolean | undefined {
  const m = PLACE_PREP_ANY.exec(phrase);
  if (m === null) return undefined;
  const prep = m[0]
    .slice(0, m[0].length - m[1]!.length)
    .replace(/\bthe\s*$/i, '')
    .trim()
    .replace(/\s+/g, ' ');
  const object = m[1]!.trim();
  const rest = object.replace(new RegExp(TIME_WORD.source, 'gi'), ' ').replace(/\s+/g, ' ').trim();
  if (rest.length === 0 || DAY_PART.test(rest)) return true;
  if (NEAR_PREP.test(prep)) return true;
  return inThread(object, thread);
}

/**
 * True when `text` reads as the next ask for Trav. Every path needs the thing
 * the line is about to be anchored (`isAnchored`):
 *  (a) a follow-up opener whose object is anchored ("what about best in
 *      belém?", "and in belém?", "is there one near the castle?");
 *  (b) a bare fragment of at most 4 words that is itself anchored ("near the
 *      castle?", "manteigaria?" after Trav named it, "the beach?");
 *  (c) the search gate's own evidence on the line (`askEvidence`: a named
 *      search rule, the open path's outside-world evidence, the Trav domain),
 *      which is anchored by (ii) by construction;
 *  (d) r3 item 4: "can you find / recommend / suggest / look up / check" + an
 *      anchored object, and the "where's good" idiom with a content word in
 *      the thread.
 * Blocked on every path: a person (a member's name, a kin or people word, a
 * pronoun or chat shorthand outside (d), "@someone", "who's…", the group), a
 * belonging or possessed thing, an everyday location, "is X here/there",
 * past-tense opinion, "is there time/food/anyone", a reaction, an
 * exclamation, the member's own news, over 240 characters.
 */
export function isFollowUpAsk(
  text: string,
  otherNames: readonly string[] = [],
  thread = '',
): boolean {
  const t = clean(text);
  if (t.length === 0 || t.length > FOLLOW_UP_MAX_CHARS) return false;
  const body = t.replace(TRAILING_NOISE, '');
  const core = body
    .replace(/[?!.,\s]+$/, '')
    .replace(LEAD, '')
    .trim();
  if (core.length === 0) return false;
  if (INTERJECTION.test(core) || EXCLAMATION.test(core)) return false;
  if (blocked(core, otherNames) || TO_PEOPLE.test(core) || PEOPLE_SHAPES.test(core)) return false;
  if (statusOnly(core, body)) return false;
  // (d) the two idioms; "you" is allowed only in the lookup request
  const lookup = LOOKUP_REQUEST.exec(core);
  if (lookup !== null) {
    const object = core.slice(lookup[0].length).trim();
    return !PERSON_PRONOUN.test(object) && isAnchored(object, thread, otherNames);
  }
  if (PERSON_PRONOUN.test(core)) return false;
  if (WHERE_GOOD.test(core)) return inThread(core.replace(WHERE_GOOD, ' '), thread);
  const opener = FOLLOW_UP_OPENER.exec(core);
  if (OWN_NEWS.test(core) && opener === null) return false;
  // (a)
  if (opener !== null) {
    const object = core.slice(opener[0].length).trim();
    if (isAnchored(object, thread, otherNames)) return true;
  }
  // (b) a fragment asks: it ends in "?" and has no verb of its own ("the queue was insane")
  const fragment = core.replace(/^(?:and|or)\s+/i, '');
  const fw = words(fragment);
  const isFragment =
    /\?$/.test(body) &&
    fw.length > 0 &&
    fw.length <= 4 &&
    !FRAGMENT_OPENER.test(fragment) &&
    !FRAGMENT_VERB.test(fragment);
  // T-251 r2: "<thing> <preposition> <place>" looks for a thing ("natas in
  // belém?", "tapas in gracia?", "the beach in cascais?"): judged as before
  // T-251. A head that is no thing looked for ("dinner at the hotel?", "back
  // at the hotel?") leaves the line a status check, like a bare place line.
  const prepAt = PLACE_PREP_ANY.exec(fragment);
  const head = prepAt !== null && prepAt.index > 0 ? fragment.slice(0, prepAt.index).trim() : '';
  const looksFor =
    head.length > 0 &&
    !blocked(head, otherNames) &&
    !NOT_A_THING.test(head) &&
    (inThread(head, thread) || namesPlace(head) || LOOKED_FOR.test(head));
  // T-251: the place rule covers a bare place fragment and a line that opens
  // with a place preposition; a real question with a place in it ("how far is
  // it from the castle") keeps the gate's evidence
  const place =
    !looksFor && (isFragment || PLACE_PREP_START.test(fragment))
      ? placeSaid(fragment, thread)
      : undefined;
  if (isFragment) {
    // T-251: a bare place fragment is judged on that place alone
    if (place !== undefined) {
      if (place && isAnchored(fragment, thread, otherNames)) return true;
    } else if (isAnchored(fragment, thread, otherNames)) return true;
  }
  // (c)
  const evidence = askEvidence(body, otherNames);
  // T-251: a place never said in the thread is no outside-world evidence on
  // its own ("at the market?", "on the beach by the big umbrella?"); only a
  // named search rule or the Trav domain counts then ("entry price at the museum?")
  if (place === false) return evidence.named || evidence.travDomain;
  return evidence.outside || evidence.travDomain;
}

/**
 * "what about belém?", "how about near the castle", "and in belém?", "same
 * for sintra?": the previous ask, moved somewhere else.
 */
export const RETARGET_MAX_WORDS = 8;
const RETARGET =
  /^(?:(?:and|or|so)\s+)?(?:(?:what|how)\s+about|(?:and|or)\s+(?:in|at|near|around|by|on)|same\s+(?:but\s+)?(?:for|in|at|near|around))\b\s*/i;

/** "trav what about belém?" re-aims the same way as the unnamed line. */
function withoutAddress(text: string): string {
  return clean(text).replace(/^(?:(?:hey|hi|yo|ok(?:ay)?)[\s,]+)?@?trav\b[\s,:;!.]*/i, '');
}

/**
 * r2: what a retarget may move the ask to: a place, an area or a time, a few
 * words, nothing else. No number or amount, no "-ing" action ("splitting
 * it", "settling up", "logging it"), no person or object pronoun ("for us",
 * "delete it"), no bookable thing ("2 tickets", "a cabana", "a table").
 */
const RETARGET_REMAINDER_MAX_WORDS = 5;
const TIME_ING = /^(?:morning|evening|spring|thanksgiving)$/i;
const NOT_A_PLACE =
  /\d|[€$£]|\b(?:it|this|that|these|those|us|me|we|i|you|u|them|him|her|everyone|everybody|all of us|each)\b|\b(?:tickets?|seats?|tables?|cabanas?|rooms?|beds?|flights?|cars?|rentals?|reservations?|bookings?|passes|pass|tour|tours|transfers?)\b|\b(?:without|except|but\s+not|minus|deposits?|refunds?|shares?|bills?)\b/i;

function placeOrTime(remainder: string, memberNames: readonly string[]): boolean {
  const ws = words(remainder);
  if (ws.length === 0 || ws.length > RETARGET_REMAINDER_MAX_WORDS) return false;
  if (NOT_A_PLACE.test(remainder)) return false;
  // r3 item 2: a member in it ("without henry") is a change of who, never a place
  if (namesSomeone(remainder, memberNames) || PEOPLE.test(remainder)) return false;
  if (ws.some((w) => w.endsWith('ing') && !TIME_ING.test(w))) return false;
  return true;
}

/** True when `text` re-aims the member's previous ask to a place, area or time ("what about belém?"). */
export function isRetarget(text: string, memberNames: readonly string[] = []): boolean {
  const t = withoutAddress(text).replace(TRAILING_NOISE, '').replace(LEAD, '');
  if (t.length === 0 || t.split(/\s+/).length > RETARGET_MAX_WORDS) return false;
  const m = RETARGET.exec(t);
  if (m === null) return false;
  if (deniedForSearch(t)) return false;
  return placeOrTime(t.slice(m[0].length).replace(/[?!.,\s]+$/, ''), memberNames);
}

/**
 * T-239: the text the search gate reads for a re-aimed follow-up. The gate
 * reads one message, and "how about belém?" alone says nothing about what is
 * wanted there; read with the ask Trav just answered it does. r2: only for a
 * retarget to a place, area or time that passes every deny rule on its own
 * (`isRetarget`); every deny rule then sees both lines too. The loop offers
 * the `needs_normal_turn` backstop on any turn this text made a search turn.
 * Undefined when `text` is not such a retarget or there is no previous ask.
 */
export function retargetGateText(
  text: string,
  previousAsk: string | undefined,
  memberNames: readonly string[] = [],
): string | undefined {
  if (previousAsk === undefined || !isRetarget(text, memberNames)) return undefined;
  const prev = withoutAddress(previousAsk);
  if (prev.length === 0) return undefined;
  return `${prev}\n${withoutAddress(text)}`;
}

// ---------- T-276: the answer to Trav's own question about a place ask ----------
// ---------- T-276: the answer to Trav's own question about a place ask ----------

/**
 * T-276: words that say where, on their own ("north", "the coast", "the old
 * town", "grace bay"). r3 (A2): such a word is evidence only as the HEAD of
 * a phrase (`placeHeaded`), so "beach vibes", "old town charm" or "bay area
 * energy" name no place. "side" is no area word: "the north side" counts by
 * its head "north", "side quest" by nothing.
 */
const AREA_WORD =
  /^(?:north|south|east|west|northern|southern|eastern|western|north-?east|north-?west|south-?east|south-?west|northeast|northwest|southeast|southwest|coast|coastal|seaside|beachside|beach|beaches|town|centre|center|downtown|uptown|hills?|river|riverside|waterfront|seafront|harbou?r|cliffs?|bay|village|outskirts|city|island|mountains?|shore|coastline|cove|lagoon|cape|peninsula|quarter|district|neighbou?rhood|water)$/iu;

/** r3 (A2): "praia das maçãs", "playa de la barceloneta": a beach named after it. */
const BEACH_OF = /^(?:praia|playa|plage)\s+(?:da|das|do|dos|de|del|la|el|des|du)\s+\S/iu;

/** r3 (A2): idioms whose head is an area word but that say no place. */
const PLACE_IDIOM = /\bcoast\s+to\s+coast\b/i;

/** r3 (A2): split points of an answer: punctuation and place prepositions ("north - towards praia das macas"). */
const SEGMENT_SPLIT =
  /\s*[-–—,;/&]\s*|\s+(?:towards?|toward|near|nearby|by|around|in|on|at|or|and|from|with|along|past|over|close\s+to|next\s+to)(?=\s|$)|^(?:towards?|toward|near|nearby|by|around|in|on|at|from|with|along|past|over|close\s+to|next\s+to)(?=\s|$)/giu;
/** r3 (A2): words in front of a phrase's head that say nothing ("the", "up", "out"). */
const SEGMENT_LEAD = /^(?:(?:the|a|an|up|out|down|over|back|just|maybe|probably|right)\s+)+/iu;
/** r3 (A2): words after a phrase's head that say nothing ("the north side tho", "the coast one"). */
const SEGMENT_TAIL =
  /(?:\s+(?:one|ones|side|bit|area|end|part|way|tho|though|then|pls|please|ig|imo|i guess|i think|probably|maybe|lol))+$/iu;
/** r3 (A2): gate place words that are no place when they head a phrase ("the local one", "the cheap spot"). */
const NOT_A_HEAD =
  /^(?:near|nearby|nearest|closest|local|locally|spots?|places?|open|opens|opening|closed|closes|closing|hours)$/i;
/** r3 (A3): "sound" read as a verb unless it heads a place ("chalk sound", "Chalk Sound"). */
const SOUND_COMPLEMENT =
  /^(?:good|great|fine|fun|like|ok|okay|nice|right|amazing|perfect|lovely|cool|bad|weird|off|about)$/i;

/** T-276 r2: reaction tokens; one at either end makes the line chatter ("lol the north remembers"). */
const REACTION =
  /^(?:lol+|lmao+|lmfao+|rofl|haha+|hehe+|ha+|omg+|ugh+|wow+|yay+|ooh+|aww+|damn|bruh|fr|ngl|tbh)$/i;

/** T-276 r2: "idk, somewhere with a view", "maybe the coast": hedges in front of an answer. */
const ANSWER_LEAD =
  /^(?:(?:idk|i dunno|dunno|hm+|um+|uh+|erm|maybe|probably|prob|i think|i guess|i'?d say)[\s,.:-]+)+/i;

/**
 * T-276 r2: a finite verb or a copula makes a line a statement or a plan,
 * not an answer naming a place ("the beach was packed", "natas are
 * overrated", "coast is clear", "heading to the beach now", "wanna go").
 * `FRAGMENT_VERB` plus the everyday verbs of chat.
 */
const ANSWER_VERB =
  /\b(?:remembers?|heading|headed|going|gonna|wanna|want|wants|go|goes|come|comes|coming|leave|leaving|love|loved|loves|like|liked|likes|hate|hated|think|thought|pick|choose|know|knew|need|needs|lets|let's|guess|reckon|prefer|say|said|feel|felt|walk|walked|drive|drove|meet|eat|ate|try|tried|stay|staying|stayed|saw|seen|see|loving|packed)\b|\b\w+(?:'|’)(?:re|m|ll|ve|d)\b|\b(?:it|that|there|here|what|who|he|she|this)(?:'|’)s\b/i;

/** T-276 r2: words that answer something, never "which spot?" ("yes", "both", "later", "thanks"). */
const NOT_A_PLACE_ANSWER =
  /^(?:yes|yeah|yep|yup|no|nope|nah|ok|okay|k|sure|both|neither|none|all|any|anything|nvm|nevermind|never mind|later|tomorrow|today|tonight|thanks|thank you|thx|ty|maybe|idk|dunno|whatever|same|fine|good|great|cool|nice|perfect|true|right|wait|hmm+|what|why|how|who|where|when|which|hungry|tired|starving|lovely|awesome|amazing|beautiful|exactly|agreed|deal|bet|word|facts|noted|got it|gotcha|ofc|obviously|definitely|absolutely|totally|honestly|literally|seriously|really|either way|same here|love it|no idea|not sure|up to you|dealer'?s choice|surprise me)$/i;

/** T-276 r2: money in an answer (an amount, a currency word): never a place. */
const MONEY_WORD = /\d|[€$£]|\b(?:euros?|eur|dollars?|usd|bucks|quid|pounds?|gbp|cents?)\b/i;

/** T-276 r2: what a place preposition may not point at ("towards the end of the day"; r3: "in general"). */
const ABSTRACT_OBJECT =
  /\b(?:end|start|beginning|middle|day|days|night|morning|evening|afternoon|time|times|week|weekend|bit|point|way|top|bottom|rest|moment|minute|hour|idea|plan|general|particular|person|case|fact|love|theory)\b/i;

/** T-276 r2: a place preposition and its object; the object has to be a place. */
const DIRECTED =
  /\b(?:towards?|toward|near|nearby|by|close to|next to|around|in|on|at|from)\s+(?:the\s+)?([^,.;!?]+)/gi;

/**
 * T-276 r2: "in / at / on the <thing>" opening the line: a status line
 * (T-251) unless the thread said that thing. r3 (A3): "by the water" says
 * where, not where someone is.
 */
const STATUS_LINE = /^(?:in|at|on)\s+the\s+(.+)$/i;

/** T-276 r2: Trav's question asks which place or where. Only matched against, never an instruction. */
const WHICH_QUESTION =
  /\b(?:which|where|what (?:spot|place|area|part|beach|one|town|side|neighbou?rhood))\b/i;

/**
 * T-276 r3 item 3: the words of Trav's own question that may anchor an
 * answer: place-like words only (an area word, the gate's place words, a
 * thing people look for). Trav's question is model text: it is never part
 * of the gate text, and only these words of it are matched against.
 */

/** Lowercase, accents off ("Belém" ⇒ "belem", "maçãs" ⇒ "macas"). */
function foldPlace(text: string): string {
  return words(text.normalize('NFD').replace(/\p{M}/gu, '')).join(' ');
}

/**
 * T-276 r3 (A1): the options Trav's own which-question named ("which
 * sunset spot, cascais or guincho?" ⇒ cascais, guincho): the content words
 * of the parts of an either/or sentence that hold no question word. Only
 * matched against, never an instruction, never part of the gate text.
 */
function optionWordsOf(question: string, otherNames: readonly string[]): string[] {
  const out: string[] = [];
  for (const sentence of question.split(/[?!.\n]+/)) {
    if (!/\bor\b/i.test(sentence)) continue;
    for (const part of sentence.split(/\s*,\s*|\s+or\s+/i)) {
      if (/\b(?:which|where|what|do|does|did|want|mean|should|shall)\b/i.test(part)) continue;
      for (const w of words(part))
        if (!FILLER.has(w) && w.length >= 4 && !NOT_A_THING.test(w) && !blocked(w, otherNames))
          out.push(w);
    }
  }
  return out;
}

/**
 * T-276 r3 item 3: the words of Trav's own question that may anchor an
 * answer: place-like words (an area word, the gate's place words, a thing
 * people look for) and, in a which-question, the options it named (A1).
 * Trav's question is model text: it is never part of the gate text, and only
 * these words of it are matched against.
 */
function placeWordsOf(question: string, otherNames: readonly string[] = []): string {
  const placeLike = words(question).filter(
    (w) => AREA_WORD.test(w) || namesPlace(w) || LOOKED_FOR.test(w),
  );
  const options = WHICH_QUESTION.test(question) ? optionWordsOf(question, otherNames) : [];
  return [...placeLike, ...options].join(' ');
}

/** r3 (A1): `phrase` (folded) is, or ends with, one of the trip's own place names. */
function endsWithKnownPlace(phrase: string, known: readonly string[]): boolean {
  return known.some((k) => k.length > 0 && (phrase === k || phrase.endsWith(` ${k}`)));
}

/**
 * r3 (A3): the line with the trip's own place names blanked out, and "sound"
 * blanked where it names a place, not a verb ("chalk sound", "Chalk Sound";
 * never "sounds good"), so a name never reads as a verb or a time.
 */
function withoutPlaceNames(answerCore: string, known: readonly string[]): string {
  let t = ` ${foldPlace(answerCore)} `;
  for (const k of known) if (k.length > 0) t = t.split(` ${k} `).join(' _ ');
  const raw = answerCore.split(/\s+/);
  const nounSound = raw.some((w, i) => {
    if (i === 0 || !/^sound$/i.test(w.replace(/[^\p{L}]/gu, ''))) return false;
    const prev = raw[i - 1]!.replace(/[^\p{L}]/gu, '');
    const next = (raw[i + 1] ?? '').replace(/[^\p{L}]/gu, '');
    const placeLike = /^\p{Lu}/u.test(prev) || AREA_WORD.test(prev) || namesPlace(prev);
    return placeLike && !SOUND_COMPLEMENT.test(next);
  });
  if (nounSound) t = t.replace(/ sound /g, ' _sound ');
  return t.trim();
}

/**
 * r3 (A2): some phrase of the answer has a place as its head. The answer is
 * split on punctuation and place prepositions; each phrase loses its leading
 * "the / up / out…" and its trailing "one / side / bit / tho…", and counts
 * when it starts with somewhere / anywhere, is a beach "of" something, is or
 * ends with one of the trip's own place names, or its last word is an area
 * word, a place by the gate's own words, a noun "sound", or a word of the
 * thread (the member's ask, the place words and options of Trav's question).
 */
function placeHeaded(blanked: string, known: readonly string[], thread: string): boolean {
  const said = new Set(words(thread).map(stem));
  const parts = blanked.replace(SEGMENT_SPLIT, ' | ').split('|');
  return parts.some((raw) => {
    const seg = raw.trim().replace(SEGMENT_LEAD, '').replace(SEGMENT_TAIL, '').trim();
    if (seg.length === 0) return false;
    if (/^(?:somewhere|anywhere)\b/.test(seg) || BEACH_OF.test(seg)) return true;
    // "_" stands for one of the trip's own place names (`withoutPlaceNames`)
    if (endsWithKnownPlace(seg, known) || /(?:^|\s)_$/.test(seg)) return true;
    const head = seg.split(/\s+/).at(-1)!;
    if (head === '_sound') return true;
    if (AREA_WORD.test(head) || (namesPlace(head) && !NOT_A_HEAD.test(head))) return true;
    return !FILLER.has(head) && head.length >= 4 && !NOT_A_THING.test(head) && said.has(stem(head));
  });
}

/**
 * T-276: true when `answer` reads as the asker's answer to Trav's own
 * clarifying question about a place ask. Positive evidence only; when in
 * doubt the turn stays the reply-window turn it always was. In order:
 *  - never: over 240 characters, a line ending in "!", a reaction token at
 *    either end or alone, an exclamation, an either/or question, a finite
 *    verb or copula, a new question or request, a person, a pronoun, own
 *    news, a plan for the people in the chat, a status line, a belonging,
 *    a possessed thing, an everyday location, money, a time word, a word
 *    that answers something else ("yes", "both", "later", "thanks"), an
 *    idiom ("coast to coast");
 *  - a place preposition's object must be a place, not "the end of the
 *    day" or "general"; "in / at / on the X" opening the line only when the
 *    thread said X (T-251: "on the beach" is a status);
 *  - then (r3, A1/A2): a place after a place preposition ("near the
 *    resort", "in cascais"), or some phrase whose HEAD is a place
 *    (`placeHeaded`): an area word, a place by the gate's own words, one of
 *    the trip's own place names (`knownPlaces`: the trip city, the country's
 *    names, activity venues and addresses, ride-fare areas and stops, ticket
 *    venues), an option Trav's which-question named, or a word of the
 *    member's ask; "either" to a which-question. A bare name with none of
 *    that evidence ("lily", "pass", "sintra" on a Barcelona trip) is no
 *    answer: a known miss, the reply-window turn it always was.
 */
export function answersPlaceQuestion(
  answer: string,
  ask: string,
  travQuestion: string,
  otherNames: readonly string[] = [],
  knownPlaces: readonly string[] = [],
): boolean {
  const t = clean(answer);
  if (t.length === 0 || t.length > FOLLOW_UP_MAX_CHARS) return false;
  if (/!\s*$/.test(t)) return false;
  const body = t.replace(TRAILING_NOISE, '');
  const asked = /\?$/.test(body);
  const coreCased = body
    .replace(/[?!.,\s]+$/, '')
    .replace(LEAD, '')
    .replace(ANSWER_LEAD, '')
    .trim();
  const core = coreCased.toLowerCase();
  const ws = words(core);
  if (ws.length === 0) return false;
  if (REACTION.test(ws[0]!) || REACTION.test(ws.at(-1)!)) return false;
  if (INTERJECTION.test(core) || EXCLAMATION.test(core) || statusOnly(core, t)) return false;
  // a new either/or question ("beach or pool?") asks; it does not answer
  if (asked && /\bor\b/i.test(core)) return false;
  const which = WHICH_QUESTION.test(travQuestion);
  if (/^either(?: one| of them)?$/i.test(core)) return which;
  const known = [...new Set(knownPlaces.map(foldPlace).filter((k) => k.length >= 4))];
  // the trip's own names and a noun "sound" never read as a verb ("chalk sound")
  const blanked = withoutPlaceNames(coreCased, known);
  if (FRAGMENT_VERB.test(blanked) || ANSWER_VERB.test(blanked)) return false;
  // r3 (A3): "anywhere in town" answers; "anywhere good?" asks
  const opener = blanked.replace(/^anywhere(?=\s+(?:in|near|on|by|around|with|close)\b)/, 'x');
  if (FRAGMENT_OPENER.test(opener) || LOOKUP_REQUEST.test(core)) return false;
  if (TO_PEOPLE.test(core) || PEOPLE_SHAPES.test(core) || PERSON_PRONOUN.test(core)) return false;
  if (OWN_NEWS.test(core) || NOT_A_THING.test(core) || blocked(core, otherNames)) return false;
  if (MONEY_WORD.test(core) || TIME_WORD.test(core) || NOT_A_PLACE_ANSWER.test(core)) return false;
  if (PLACE_IDIOM.test(core)) return false;
  // the member's own ask, and only the place words and options of Trav's question
  const thread = `${ask}\n${placeWordsOf(travQuestion, otherNames)}`;
  const status = STATUS_LINE.exec(core);
  if (
    status !== null &&
    !inThread(status[1]!, thread) &&
    !endsWithKnownPlace(foldPlace(status[1]!), known)
  )
    return false;
  for (const m of blanked.matchAll(DIRECTED)) {
    const object = m[1]!.trim();
    if (object.length === 0 || ABSTRACT_OBJECT.test(object)) return false;
  }
  if (PLACE_PREP_ANY.test(core)) return true;
  return placeHeaded(blanked, known, thread);
}

/**
 * T-276 (QA F8): the text the search gate reads for the asker's answer to
 * Trav's own clarifying question about their place or current-info ask
 * ("where can we go for pastel de nata near the sunset place?" → "which
 * sunset spot?" → "north - towards praia das macas."). Like a retarget
 * (`retargetGateText`), the gate reads the ask and the answer together, so
 * every deny rule sees both member lines. Trav's question is never part of
 * the gate text: only its place words and named options are matched
 * against, to see whether the answer picks one of them up. `knownPlaces`
 * are the trip's own place names (see `answersPlaceQuestion`). Undefined
 * when there is no such ask, the ask was no search or place ask on its own,
 * or the line does not read as an answer.
 */
export function placeAnswerGateText(
  answer: string,
  originalAsk: string | undefined,
  travQuestion: string,
  memberNames: readonly string[] = [],
  knownPlaces: readonly string[] = [],
): string | undefined {
  if (originalAsk === undefined) return undefined;
  const prev = withoutAddress(originalAsk);
  if (prev.length === 0 || webSearchAskKind(prev, memberNames) === undefined) return undefined;
  const said = withoutAddress(answer);
  if (!answersPlaceQuestion(said, prev, travQuestion, memberNames, knownPlaces)) return undefined;
  return `${prev}\n${said}`;
}
