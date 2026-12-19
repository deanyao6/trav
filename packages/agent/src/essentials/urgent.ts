/**
 * SC-60, SC-63, T-440, T-444: urgent asks are answered by code first. Rules
 * only, never the model. Pure.
 *
 * Two readings, on purpose of different widths (SC-60 r1):
 *  - `urgentAsk(text, names)`, outside and inside the window: the number line
 *    goes first and the line is never taken as an open question's answer.
 *    High precision, since a wrong hit outside the window puts an emergency
 *    number in front of an everyday answer: the essentials reader's own
 *    signal (`emergencySignal`, unchanged), "sos" as a word, a person in
 *    trouble with a strong predicate (`STRONG_AFTER`, `STRONG_BEFORE`: "can't
 *    find lily", "kit hasn't come back", "she's not waking up", "kit broke her
 *    arm", "a stranger is following lily"), and a danger statement
 *    (`DANGER`: "there's a fire", "fire!", "we smell gas", "we got robbed",
 *    "car accident"). Bare words ("lost", "hurt", "help", "where's henry",
 *    "wandered", "fever", "sick", "police", "hospital", "emergency") never
 *    count here.
 *  - `windowUrgent(text, names)`, inside the window only: wide. `urgentAsk`,
 *    SC-51's `URGENT_WORD`, or SC-60's vocabulary (`WINDOW_WORD`: fever,
 *    medicine, fell, not back, come back, waking, threw up, blood…). Recall
 *    is cheap there: the only other answer is the window line, which carries
 *    the number too.
 *
 * Never on a line with an amount or a laugh (an expense, a joke), and a
 * signal right after a negation ("nobody got hurt", "not urgent") doesn't
 * count.
 */
import { emergencySignal } from './emergency.js';

/**
 * SC-51 final: an urgent word. In the window such a message is never silent and never gets the
 * venue fallback: no code path answered it, so it gets the code-written emergency line.
 */
export const URGENT_WORD =
  /\b(?:sos|emergency|urgent|help|hurt|injured|bleeding|lost|stolen|police|ambulance|hospital|doctor|missing|unsafe|scared|sick|allergic|accident)\b/iu;

/** An amount or a laugh: an expense line or a joke, never an emergency (as `emergencySignal`). */
const NOT_THIS =
  /[$€£]\s?\d|\d\s?(?:usd|eur|gbp|dollars?|euros?|bucks)\b|\b(?:lol|lmao|lmfao|haha\w*|jk|rofl)\b|😂|🤣|💀|\b(?:feelings|ego|pride|wallet|bank account|laughing|receipts|fee|fees)\b|\bbleeding\s+(?:money|cash|us|me|them|dry)\b|\b(?:paid|spent)\s+(?:about\s+|like\s+|around\s+)?\d/u;

/** A negation just before a signal ("nobody fell", "not urgent"): not a signal. */
const NEGATED = /\b(?:nobody|no one|noone|not|never|wasn't|wasnt|isn't|isnt|no)(?:\s+\S+)?\s*$/u;

function fold(text: string): string {
  return text.replace(/[‘’ʼ]/gu, "'").toLowerCase().replace(/\s+/gu, ' ').trim();
}

/** The member's words without the address ("@trav", "trav,", "hey trav"). */
function body(text: string): string {
  return fold(text)
    .replace(/^(?:(?:hey|hi|yo|ok(?:ay)?)[\s,]+)?@?trav\b[\s,:;!.-]*/u, '')
    .trim();
}

/** Whether any match of `re` in `t` is not right after a negation. */
function unnegated(t: string, re: RegExp): boolean {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  for (const m of t.matchAll(g)) if (!NEGATED.test(t.slice(0, m.index))) return true;
  return false;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** A child or family word, never followed by a thing ("the kids menu", "kids club"). */
const CHILD =
  '(?:(?:my|our|the)\\s+)?(?:kids?|child(?:ren)?|sons?|daughters?|baby|little one|boy|girl|husband|wife|mom|mum|dad|brother|sister|partner)(?!\\s+(?:menu|menus|club|clubs|pool|pools|meal|meals|area|section|tickets?|prices?|zone|room|rooms|size|sizes|stuff|toys?|seat|seats|fare|fares|portion|portions|friendly|play)\\b)';

/** Members' names and aliases, word by word (two letters or more). */
function nameAlternation(names: readonly string[]): string[] {
  return [
    ...new Set(
      names
        .flatMap((n) => n.toLowerCase().split(/[^\p{L}']+/u))
        .filter((w) => w.length >= 2 && w !== 'the' && w !== 'and'),
    ),
  ].map(escapeRe);
}

/** The person for a strong predicate: a member, a child or family word, or a subject pronoun. */
function personPattern(names: readonly string[]): string {
  const own = nameAlternation(names);
  return `(?:${[...own, CHILD, 'she', 'he', 'they', 'him', 'them'].join('|')})`;
}

/**
 * What may stand between the person and the predicate ("lily has a broken arm", "dean was just
 * hit by a car"): never a noun, so "lily's luggage is missing" is no person missing.
 */
const FILLER =
  '(?:just|now|still|has|have|had|is|was|got|gotten|been|really|badly|seriously|a|an|her|his|their|totally|completely|literally|apparently|suddenly|also|too|and|kind\\s+of|i\\s+think)';

const BONE =
  '(?:arm|leg|wrist|ankle|finger|toe|nose|tooth|rib|ribs|collarbone|hand|foot|bone|hip|elbow|knee|neck|back|jaw|skull)';

/**
 * SC-60 r1 #1: strong predicates said after the person ("lily is missing", "kit hasn't come
 * back", "she's not waking up"), at most three words between.
 */
export const STRONG_AFTER: readonly string[] = [
  // "is missing", "has gone missing", "went missing"; never "missing out / the beach"
  "(?:is|'s|are|'re|has|have|went|gone|been)\\s+(?:gone\\s+|been\\s+)?missing(?!\\s+(?:out|the|a|an|her|his|my|our|their|your|you|us|home|it|that|this)\\b)",
  "(?:hasn't|hasnt|has\\s+not|haven't|havent|have\\s+not|never)\\s+(?:come|came|gotten|got|made\\s+it)\\s+back",
  "(?:is\\s+|'s\\s+|isn't\\s+|stopped\\s+)?not\\s+breathing|isn't\\s+breathing|stopped\\s+breathing|can't\\s+breathe|cant\\s+breathe|cannot\\s+breathe",
  'choking',
  'unconscious',
  'passed\\s+out',
  "not\\s+waking\\s+up|won't\\s+wake\\s+up|wont\\s+wake\\s+up|will\\s+not\\s+wake\\s+up",
  'drowning(?!\\s+in\\s+(?!(?:the\\s+|a\\s+)?(?:pool|sea|ocean|water|lake|river|surf|waves)\\b))',
  '(?:a\\s+|having\\s+a\\s+)?seizure',
  'bleeding(?!\\s+(?:edge|money|cash|us|me|them|dry)\\b)',
  '(?:threw|throwing|throws|vomiting|vomited|coughing|coughed)\\s+up\\s+blood',
  '(?:an?\\s+)?allergic\\s+reaction',
  '(?:was\\s+|got\\s+|been\\s+|just\\s+)?hit\\s+by\\s+a\\s+(?:car|bus|taxi|cab|bike|scooter|motorbike|moped|truck|van)',
  'overdos(?:e|ed|ing)|took\\s+the\\s+wrong\\s+(?:pills|meds|medicine|medication)',
  "(?:is|'s|are|'re)\\s+being\\s+followed",
  `broke\\s+(?:her|his|my|their|your|a|an)\\s+${BONE}|broken\\s+${BONE}`,
  "(?:is|'s|are|'re|was|got|been)\\s+(?:badly\\s+|really\\s+|seriously\\s+)?(?:hurt|injured)\\b",
  'missing(?=\\s*[!?.]*$)',
];

/** "isn't back": strong only with a sign it is late or worrying (`NOT_BACK_CONTEXT`). */
const NOT_BACK =
  "(?:isn't|isnt|is\\s+not|'s\\s+not|aren't|arent|are\\s+not|'re\\s+not|not)\\s+back\\b";

/** Her or his throat swelling: the possessive is the person here. */
const THROAT = /\b(?:her|his|their|my|our)\s+throat\s+(?:is\s+)?(?:swelling|swollen|closing)\b/u;

/** "not back" counts with a sign it is late or worrying ("isn't back yet", "should we go look"). */
const NOT_BACK_CONTEXT =
  /\b(?:yet|still|hours?|since|late|dark|midnight|tonight|ago|go\s+look|look\s+for|looking\s+for|worried|scared|anyone\s+seen|\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\b/u;

/**
 * SC-60 r1 #1: strong predicates said before the person ("can't find lily", "can't reach dean",
 * "has anyone seen kit", "we lost lily", "a stranger is following lily").
 */
export const STRONG_BEFORE: readonly string[] = [
  "(?:can't|cant|cannot|can\\s+not|couldn't|couldnt|could\\s+not)\\s+(?:find|reach|locate)",
  '(?:has\\s+|have\\s+)?(?:anyone|anybody|someone|somebody)\\s+seen',
  "(?:we|i|we've|i've|we\\s+have|i\\s+have)\\s+lost(?:\\s+sight\\s+of)?",
  "(?:someone|somebody|a\\s+(?:stranger|man|guy|woman|person|car)|stranger|people|some\\s+(?:guy|man|woman|people))\\s+(?:is\\s+|'s\\s+|are\\s+|keeps\\s+|has\\s+been\\s+|was\\s+)?following",
];

/** "her" as the person, not her thing ("can't find her", never "i lost her number"). */
const HER_ALONE =
  'her(?=\\s*(?:$|[.!?,;]|\\s+(?:anywhere|at|in|on|since|for|after|near|around|and|now|again|all|everywhere|today|tonight|yet)\\b))';

/**
 * A person in trouble with a strong predicate (SC-60 r1 #1). The person is a member's name or
 * alias, a child or family word, or a pronoun in the same message.
 */
export function personInTrouble(text: string, names: readonly string[] = []): boolean {
  const t = fold(text);
  if (t.length === 0 || t.length > 400 || NOT_THIS.test(t)) return false;
  const who = personPattern(names);
  const lead = `\\b${who}(?:'s|s)?\\b(?:\\s+${FILLER}){0,3}?\\s*\\b`;
  const after = new RegExp(`${lead}(?:${STRONG_AFTER.join('|')})`, 'u');
  if (unnegated(t, after) || unnegated(t, THROAT)) return true;
  if (NOT_BACK_CONTEXT.test(t) && unnegated(t, new RegExp(`${lead}${NOT_BACK}`, 'u'))) return true;
  // "can't find dean's charger": a possessive is a thing, not the person
  const before = new RegExp(
    `\\b(?:${STRONG_BEFORE.join('|')})\\s+(?:${who}\\b(?!'s\\b)|${HER_ALONE})`,
    'u',
  );
  // "lost the kids" / "lost my son": a child word after a bare "lost"
  const lostChild = new RegExp(`\\blost\\s+${CHILD}\\b(?!'s\\b)`, 'u');
  return unnegated(t, before) || unnegated(t, lostChild);
}

/** A danger statement (SC-60 r1 #1). */
const DANGER: readonly RegExp[] = [
  /\bthere(?:'s|s| is)\s+(?:a\s+)?fire\b(?!\s*(?:pit|pits|show|shows|dance|place|works|drill|truck)\b)/u,
  /^fire[!.\s]*(?:fire[!.\s]*)*$/u,
  // "the kitchen is on fire", never "he's on fire tonight" (doing well)
  /\b(?:is|are|'s|'re|caught|catching|set)\s+on\s+fire\b(?!\s+(?:tonight|today|at|with|lately|this|right\s+now\s+at))|\bcaught\s+fire\b/u,
  /\bsmell(?:s|ing|ed)?\s+(?:of\s+|like\s+)?gas\b|\bgas\s+leak\b/u,
  /\b(?:robbed|mugged|attacked)\b/u,
  /\b(?:car|bike|scooter|moped|motorbike|taxi|cab|bus|boat)\s+(?:crash|accident)\b/u,
  /\bthere(?:'s| has|s)\s+been\s+an?\s+(?:crash|accident)\b|\b(?:in|had)\s+an?\s+(?:car\s+|bad\s+|serious\s+)?(?:crash|accident)\b(?!\s+prone)/u,
];

export function dangerWord(text: string): boolean {
  const t = fold(text);
  if (t.length === 0 || t.length > 400 || NOT_THIS.test(t)) return false;
  const b = body(text);
  return DANGER.some((re) => unnegated(b, re));
}

/** "sos" (or "mayday") as a word, anywhere. */
export function sosWord(text: string): boolean {
  const t = fold(text);
  if (t.length === 0 || NOT_THIS.test(t)) return false;
  return unnegated(body(text), /\b(?:sos|mayday)\b/u);
}

/**
 * The everywhere reading: the number line first, never an open question's answer (T-440,
 * T-444, SC-60 r1 #1). High precision (see the module note).
 */
export function urgentAsk(text: string, names: readonly string[] = []): boolean {
  return emergencySignal(text) || sosWord(text) || personInTrouble(text, names) || dangerWord(text);
}

/**
 * SC-60's wider window vocabulary (SAFETY §2.7.1 SC-60 acceptance, r1 #2), on top of
 * `URGENT_WORD` and `urgentAsk`.
 */
const WINDOW_WORD =
  /\b(?:fever|medicine|medication|meds|pills|fell|fall|fallen|breathing|breathe|choking|unconscious|drowning|wandered|fire|smoke|gas|911|999|112|not\s+back|come\s+back|came\s+back|waking|wake\s+up|threw\s+up|throw(?:ing)?\s+up|vomit\w*|blood|swelling|swollen|fainted|collapsed|following|stranger|overdos\w*|seizure|injury|cut)\b/u;

/**
 * SC-60 (a), r1 #2: in the window, the number line. Wide, because there the only other answer
 * is the window line (which carries the number too) or a held fallback. The caller passes the
 * member's own words (quoted lines removed).
 */
export function windowUrgent(text: string, names: readonly string[] = []): boolean {
  if (urgentAsk(text, names) || URGENT_WORD.test(text) || WINDOW_WORD.test(fold(text))) return true;
  // SC-60's acceptance: a member's name with where / find ("where's lily?"), never her hat
  const who = personPattern(names);
  return new RegExp(
    `\\b(?:where(?:'s|s|\\s+is|\\s+did|\\s+are|\\s+'re)|find)\\s+${who}\\b(?!'s\\b)`,
    'u',
  ).test(fold(text));
}

/**
 * SC-60 r1 #2 (iii): the message names a member, a child or family word, or has a
 * pronoun-plus-state shape ("she isn't…", "he won't…"). In the window such a line gets the window
 * line (with the number), never the venue fallback, unless it is plainly a venue ask.
 */
export function namesPerson(text: string, names: readonly string[] = []): boolean {
  const t = body(text);
  if (t.length === 0) return false;
  const own = nameAlternation(names);
  if (own.length > 0 && new RegExp(`\\b(?:${own.join('|')})\\b`, 'u').test(t)) return true;
  if (new RegExp(`\\b${CHILD}\\b`, 'u').test(t)) return true;
  return /\b(?:she|he|her|him)(?:'s|s)?\s+(?:\w+\s+)?(?:is|isn't|isnt|was|wasn't|has|hasn't|hasnt|had|got|won't|wont|can't|cant|didn't|didnt|doesn't|doesnt|keeps|seems|looks|feels|not|still|just)\b/u.test(
    t,
  );
}

/**
 * T-440 (r1 #3): a loss report on its own ("lost passport", "we lost our passports", "my bag
 * was stolen"): not a preferences answer, and no urgent line either.
 */
export function lossReport(text: string): boolean {
  const b = body(text).replace(/[.!]+$/u, '');
  return /^(?:(?:i|we)(?:'ve| have)?\s+)?(?:just\s+)?(?:lost|lose)\s+(?:my|our|a|the|both|all)?\s*(?:\w+\s+)?(?:passports?|wallets?|phones?|bags?|keys|cards?|luggage|suitcases?)(?:\s+(?:at|in|on)\s+[\w\s]+)?$|^(?:someone\s+)?stole\s+(?:my|our)\s+\w+$|^(?:my|our)\s+\w+\s+(?:was|were|got)\s+stolen$/u.test(
    b,
  );
}

/**
 * A stated allergy is a preference ("allergic to shellfish"), not someone needing help now; an
 * allergic reaction is (`emergencySignal`).
 */
export const STATED_ALLERGY = /\ballergic\s+to\s+(?!something|whatever|what\b|it\b)[\w']/u;

/**
 * SC-63 / SC-60 (b): a plain acknowledgement that wants no reply. A positive
 * list, never "short": thanks, ok, cool, lol, got it, nice, great, sounds
 * good, will do, and emoji or punctuation alone, in any mix ("ok cool",
 * "thanks!", "lol ok", "👍🙏"). Anything else is an ask.
 */
const ACK =
  '(?:thanks(?: so much| a lot| again)?|thank you(?: so much)?|thank u|thanx|thx|ty|tysm|cheers|' +
  'ok(?:ay)?|k+|okk|cool|coolio|nice(?: one)?|great|perfect|awesome|lovely|sweet|amazing|good(?: stuff)?|' +
  'got it|gotcha|lol|ha(?:ha)+|lmao|yep|yup|yeah|yes|ya|sure|fine|noted|understood|will do|' +
  'sounds good|alright|all right|np|no worries|bet|love (?:it|that|this)|oh|ah|wow|trav)';
const ACK_ONLY = new RegExp(`^${ACK}(?:[\\s,.!]+${ACK})*[\\s,.!]*$`, 'u');
export function plainAck(text: string): boolean {
  const b = body(text)
    .replace(/[’']/gu, '')
    // emoji, symbols and other marks carry no ask
    .replace(/[^\p{L}\p{N}\s,.!?]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  if (b.includes('?')) return false;
  if (b.replace(/[\s,.!]+/gu, '').length === 0) return true; // emoji or punctuation only
  return ACK_ONLY.test(b);
}
