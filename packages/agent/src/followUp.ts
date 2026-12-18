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
 */
import type { IsoDateTime, MemberId } from '@trav/core';
import { stripInvisible } from './untrusted.js';
import { askEvidence, deniedForSearch, namesPlace } from './websearch/index.js';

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

/**
 * r3 item 3: "trav and in belém?", "trav same but 40?": a follow-up opener
 * right after the name is a request to Trav, never Trav in the third person.
 */
export function opensFollowUp(rest: string): boolean {
  const r = clean(rest).replace(LEAD, '');
  if (FOLLOW_UP_OPENER.test(r)) return true;
  // "trav near the castle?": a place fragment, asked
  return (
    /^(?:in|near|at|around|by|close\s+to|next\s+to)\s+\S/i.test(r) &&
    /\?\s*$/.test(r.replace(TRAILING_NOISE, ''))
  );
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
 * room / anyone".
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
  /\b(?:in|at|on|near|by|around|from|to|inside|outside)\s+(?:the\s+|a\s+)?(?:home|house|car|cars|way|room|rooms|door|bed|here|there|kitchen|bathroom|toilet|loo|shower|lobby|flat|apartment|airbnb|place|front|back|garage|corner|balcony|patio|terrace|pool|garden|yard|gate|gates|desk|reception|lift|elevator|stairs|entrance|exit|hall|hallway|deck|curb|kerb|car\s+park|parking|bus\s+stop|line|queue|shop|store|supermarket|office|work|school|bit|minute|min|sec|second|moment|mo|while|hour|time|it|me|us|you|\d)\b/i;
/** Place prepositions that anchor what follows them, when it is not an everyday location. */
const PLACE_PREP_ANY =
  /\b(?:in|near|at|around|by|on|from|close\s+to|next\s+to)\s+(?:the\s+)?([\p{L}][\p{L}'’ -]*)/iu;
/** Days and day parts: a re-time ("what about tomorrow?", "any open on sunday"). */
const TIME_WORD =
  /\b(?:tomorrow|tonight|today|monday|tuesday|wednesday|thursday|friday|saturday|sunday|weekend|this\s+(?:morning|afternoon|evening|week)|tomorrow\s+(?:morning|afternoon|evening|night)|next\s+week)\b/i;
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

/** People, belongings, possessed things, everyday locations, pronouns: never for Trav. */
function blocked(phrase: string, otherNames: readonly string[]): boolean {
  return (
    namesSomeone(phrase, otherNames) ||
    PEOPLE.test(phrase) ||
    BELONGINGS.test(phrase) ||
    POSSESSED.test(phrase) ||
    EVERYDAY_PLACE.test(phrase)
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
  if (
    /\?$/.test(body) &&
    fw.length > 0 &&
    fw.length <= 4 &&
    !FRAGMENT_OPENER.test(fragment) &&
    !FRAGMENT_VERB.test(fragment)
  ) {
    if (isAnchored(fragment, thread, otherNames)) return true;
  }
  // (c)
  const evidence = askEvidence(body, otherNames);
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
