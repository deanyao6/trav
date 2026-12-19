/**
 * SC-60, SC-63, T-440, T-444; T-490, T-501, T-502, SC-71, T-507 (and T-490 r1): urgent asks are
 * answered by code first. Rules only, never the model. Pure.
 *
 * Decided by SHAPE (who or what is the subject, what follows the predicate), never by more bare
 * words. Three readings, on purpose of different widths:
 *  - `urgentAsk(text, names)`, outside and inside the window: the number line goes first and the
 *    line is never taken as an open question's answer. High precision: a help-only line
 *    (`helpOnly`), "sos" as a word, a person with a LIFE/MEDICAL predicate (`LIFE_AFTER`,
 *    `LIFE_ANY`, `DANGER`: "dad collapsed", "she isn't moving", "there's a fire", "a man grabbed
 *    kit") or an AMBIGUOUS one (`AMB_AFTER`, `STRONG_BEFORE`, harm and crash shapes: "can't find
 *    lily", "lily fell", "kit's arm is broken", "we got robbed"), and the essentials reader's own
 *    signal (`emergencySignal`). Bare words ("lost", "hurt", "where's henry", "fever", "sick")
 *    never count here.
 *  - `wideUrgent(text, names)`: plus a person-shaped wide reading (`WIDE_AFTER`, `WIDE_ANY`: a
 *    person plus fever, sick, wandered off, gone for an hour…; "i don't feel safe", "rip
 *    current"). The number line in the window (whole turn), and in a DM while the member's
 *    preferences question is open (SC-71).
 *  - `windowUrgent(text, names)`, inside the window only: plus SC-51's `URGENT_WORD` and SC-60's
 *    `WINDOW_WORD`.
 *
 * How a message is read (T-490 r1, `decide`): idioms first, on the whole message (`IDIOMS`,
 * `LIFE_IDIOMS`, `LAUGH_REST`); then every clause on its own (`clausesOf`: . ! ? ; , newline,
 * "but", "wait", "except", "though", "and then", "then", "now", "actually"). A reassurance
 * ("lily's ok", "false alarm") clears only its own clause. A LIFE/MEDICAL shape in any clause is
 * urgent whatever else is said: no shrug, laugh, "kidding" or amount cancels it. An AMBIGUOUS
 * shape is cancelled only by a shrug or laugh in the message (`shrugged`) with no worry sign
 * (`WORRY`) and no second shape in another clause; an amount cancels it only in its own clause.
 * A signal right after a negation ("nobody got hurt") doesn't count.
 *
 * T-493: every reading starts from `normalise` (a line typed in a panic: "she cant breath pls",
 * "lily is unconsious", "helppp"), and the LIFE/MEDICAL shapes include swallowed or drank a
 * battery, magnet, bleach, cleaner or chemical; took someone's pills; grabbed his chest; a
 * vehicle hit a person or a person got hit; under the water, went under, not coming up (with
 * water about), face down in the pool; heatstroke; a face, lips or tongue swelling; throwing up
 * and can't stand; so pale and not answering; won't respond to me; a stranger trying to take a
 * person; fire in the <place>. "<person> missing" with no verb is AMBIGUOUS. `windowUrgent`
 * ignores laughs and shrugs. `UrgentOptions.adultsOnly` (from the caller) makes "<name> is lost"
 * with no worry sign no shape.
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

/**
 * T-502, T-490 r1 #2: a shrug or a laugh anywhere in the message ("henry hasn't come back from
 * the bar yet, typical", "chase got hurt playing padel, nothing serious", "we lost henry at the
 * club lol"). It only ever cancels an AMBIGUOUS shape (`decide`), never a LIFE/MEDICAL one.
 * "kidding" / "joking" / "jk" don't count after a negation ("i'm not kidding") or before "no
 * really", "seriously" or "help".
 */
const CANCEL =
  /\b(?:typical(?:ly)?|as\s+usual|classic|hungover|hung\s+over|nothing\s+serious|kidding|just\s+joking|joking|jk|lol|lmao|lmfao|haha\w*|rofl)\b|😂|🤣|💀/gu;

/** Whether a shrug or a laugh in `t` counts (see `CANCEL`). */
function shrugged(t: string): boolean {
  for (const m of t.matchAll(CANCEL)) {
    const w = m[0];
    if (/^(?:kidding|joking|jk|just\s+joking)$/u.test(w)) {
      if (
        /\b(?:not|no|never|isn't|isnt|ain't|aint|wasn't|wasnt)\s+(?:\w+\s+)?$/u.test(
          t.slice(0, m.index),
        )
      )
        continue;
      if (/\b(?:no\s+really|seriously|help)\b/u.test(t.slice(m.index + w.length))) continue;
    }
    return true;
  }
  return false;
}

/**
 * T-490 r1 #2: a sign the message is meant ("it's been 3 hours", "it's dark", "i'm worried",
 * "not kidding"): a shrug elsewhere in it then cancels nothing.
 */
const WORRY =
  /\b(?:hours?|hrs?|it's\s+been|its\s+been|since|dark|late|worried|worrying|scared|no\s+really|seriously|not\s+kidding|not\s+joking|\d+\s*(?:min|mins|minutes))\b/u;

/** An amount in a clause: that clause is an expense line, never an AMBIGUOUS shape. */
const AMOUNT =
  /[$€£]\s?\d|\d\s?(?:usd|eur|gbp|dollars?|euros?|bucks)\b|\b(?:paid|spent)\s+(?:about\s+|like\s+|around\s+)?\d/u;

/** Money talk in a clause ("hurt my wallet", "bleeding money"): no AMBIGUOUS shape there. */
const THING_TALK =
  /\b(?:feelings|ego|pride|wallet|bank\s+account|receipts|fee|fees)\b|\bbleeding\s+(?:money|cash|us|me|them|dry)\b/u;

/**
 * T-490 r1 #1: the clauses of a message, each read on its own. A leading "no" / "wait" is a
 * turn in the message ("he's fine, wait no he's not waking up"), not a negation.
 */
const CLAUSE_SPLIT =
  /[.!?;,\n]+|\s+(?=(?:but|wait|except|though|and\s+then|then|now|actually)\b)/gu;
function clausesOf(t: string, who?: string): string[] {
  const parts = t
    .split(CLAUSE_SPLIT)
    .map((c) =>
      c
        .replace(/^\s*(?:but|wait|except|though|and\s+then|then|now|actually)\b/u, '')
        .replace(/^(?:\s*(?:oh\s+)?(?:no+|nope|wait|actually)\b(?!\s+one\b)[\s,!.]*)+/u, '')
        .trim(),
    )
    .filter((c) => c.length > 0);
  if (who === undefined) return parts;
  // T-490 r2: "lily, isn't moving": a clause that is only a person joins the next one
  const alone = new RegExp(`^(?:omg\\s+|oh\\s+god\\s+)?${who}$`, 'u');
  const out: string[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const c = parts[i]!;
    if (alone.test(c) && i + 1 < parts.length) {
      parts[i + 1] = `${c} ${parts[i + 1]!}`;
      continue;
    }
    out.push(c);
  }
  return out;
}

/** A negation just before a signal ("nobody fell", "not urgent"): not a signal. */
const NEGATED =
  /\b(?:nobody|no one|noone|not|never|wasn't|wasnt|isn't|isnt|no(?!\s+(?:really|seriously)\b))(?:\s+\S+)?\s*$/u;

/**
 * T-493: the core life words a one-edit typo maps onto (7 letters or more), and the real words
 * one edit away from them that must never be read as one ("cooking", "blending", "downing
 * shots", "overdone"). A typo also keeps the word's first letter.
 */
const FUZZY_CORE: readonly string[] = [
  'unconscious',
  'unresponsive',
  'breathing',
  'breathe',
  'bleeding',
  'collapsed',
  'choking',
  'drowning',
  'seizure',
  'overdose',
  'overdosed',
  'allergic',
  'swallowed',
  'ambulance',
];
const FUZZY_STOP = new Set<string>([
  // real words one edit from a core word
  'cooking',
  'coking',
  'breeding',
  'bleeping',
  'blending',
  'breaching',
  'downing',
  'drowsing',
  'overdone',
  'overdoes',
  'breath',
  'breaths',
  'breathy',
  'breather',
  'breathed',
  'breathes',
  'bleeds',
  // inflections: read as they are
  'collapse',
  'collapses',
  'seizures',
  'overdoses',
  'ambulances',
  'swallower',
]);

/** Whether `a` is exactly one insert, delete, substitution or adjacent swap from `b`. */
function oneEdit(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) {
    const diff: number[] = [];
    for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) diff.push(i);
    if (diff.length === 1) return true;
    const [i, j] = diff;
    return (
      diff.length === 2 && j === i! + 1 && a[i!] === b[j] && a[j] === b[i!] // a swap
    );
  }
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  let i = 0;
  while (i < s.length && s[i] === l[i]) i += 1;
  return s.slice(i) === l.slice(i + 1);
}

/** T-493: a typo of a core life word ("unconsious", "colapsed", "siezure"), or the word. */
function fuzzyWord(w: string): string {
  if (w.length < 6 || FUZZY_STOP.has(w)) return w;
  for (const core of FUZZY_CORE) if (core[0] === w[0] && oneEdit(w, core)) return core;
  return w;
}

/**
 * T-493: a line typed in a panic, read as meant. Lower case; repeated letters (three or more)
 * and repeated punctuation collapse ("helppp", "!!!"); the apostrophe is optional (cant, wont,
 * hasnt, isnt, shes, hes, moms, dads, im); common misspellings of the core words map to the
 * word (breath after can't / not / trouble / hard to, bleading, siezing, ambulence, cnt find);
 * a one-edit typo of a core life word of 7+ letters (`FUZZY_CORE`) counts as the word.
 */
export function normalise(text: string): string {
  return (
    text
      .replace(/[‘’ʼ`´]/gu, "'")
      .toLowerCase()
      .replace(/(\p{L})\1{2,}/gu, '$1')
      .replace(/([!?.,;])\1+/gu, '$1')
      // the apostrophe is optional
      .replace(
        /\b(ca|wo|is|has|have|had|does|did|do|was|were|are|could|would|should|ai)nt\b/gu,
        "$1n't",
      )
      .replace(/\b(?:cnt|cn't|cannt)\b/gu, "can't")
      .replace(/\b(she|he|who|that|what|where|there)s\b(?!')/gu, "$1's")
      .replace(/\bim\b/gu, "i'm")
      .replace(/\bive\b/gu, "i've")
      // never "were" (a word of its own)
      .replace(/\b(they|you)re\b/gu, "$1're")
      .replace(/\b(mom|mum|dad|grandma|grandpa|granny|nana|nan|papa|mama)s\b(?!')/gu, "$1's")
      .replace(/\p{L}+/gu, fuzzyWord)
      // misspellings of the core words
      .replace(/\bbleading\b/gu, 'bleeding')
      .replace(/\bsiez(ing|ed|e)\b/gu, 'seiz$1')
      .replace(/\bambulanse\b/gu, 'ambulance')
      .replace(/\banaphylax\w*/gu, 'anaphylaxis')
      .replace(/\b(trouble|difficulty|problems?)\s+breath(?:in|ng|e)?\b/gu, '$1 breathing')
      .replace(
        /\b(can't|cannot|can\s+not|couldn't|could\s+not|not|unable\s+to|hard\s+to|struggling\s+to)\s+breath\b(?!')/gu,
        '$1 breathe',
      )
      .replace(/\s+/gu, ' ')
      .trim()
  );
}

function fold(text: string): string {
  return normalise(text);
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

/** Games and screen things: "lost chase in fifa", "choking at trivia" (T-502). */
const GAMES =
  '(?:fifa|mario\\s*kart|smash(?:\\s+bros)?|cards|card\\s+games?|chess|poker|blackjack|darts|trivia|(?:pub\\s+)?quiz|padel|tennis|golf|mini\\s*golf|ping\\s*pong|table\\s+tennis|beer\\s*pong|flip\\s+cup|uno|monopoly|catan|scrabble|wordle|connections|crossword|(?:the\\s+)?group\\s+chat|the\\s+chat|(?:video\\s+)?games?|xbox|playstation|ps5|fortnite|rock\\s+paper\\s+scissors|arm\\s+wrestling|penalties|the\\s+final|the\\s+match|charades|pictionary|jenga|cornhole|foosball|air\\s+hockey|pinball|karaoke|bowling)';

/** Apps a person is followed on (T-502: "dad is being followed on insta"). */
const APPS =
  '(?:insta(?:gram)?|ig|tiktok|tik\\s+tok|twitter|x|snap(?:chat)?|facebook|fb|strava|threads|linkedin|bereal|spotify|youtube|the\\s+app|socials?|social\\s+media|bluesky|reddit|twitch|pinterest)';

/** T-490 r2: what someone drowns in, figuratively ("drowning in work"); water is never here. */
const NOT_WATER =
  '(?:work|debt|debts|paperwork|e-?mails?|receipts|homework|laundry|admin|drinks|sangria|beers?|wine|cocktails|sauce|cheese|sorrows?|compliments|messages|notifications|tabs)';

/** T-490 r2: what someone doesn't wake up for, as an idiom: a meal, an alarm or a plan. */
const WAKE_FOR =
  '(?:breakfast|lunch|dinner|brunch|(?:the|his|her|my|their)\\s+alarms?|school|work|(?:the|our|his|her|my)\\s+flight|the\\s+tour|the\\s+ferry|the\\s+bus|check-?out)';

/** T-490 r2: "broken from the fall" is an injury, never the "broken from that bed" idiom. */
const NOT_INJURY_CAUSE =
  '(?!\\s+(?:the\\s+|a\\s+|that\\s+|this\\s+|his\\s+|her\\s+|my\\s+)?(?:fall|fell|falling|crash|accident|slip|jump|dive|hit)\\b)';

/** What someone comes back with (T-490 r1 #2): things only, never "the others" or a name. */
const THINGS_BACK =
  '(?:beers?|drinks?|food|coffees?|ice|snacks?|car|bill|change|pizza|kebabs?|groceries|shopping|wine|sangria|water|tickets?|keys|takeaway|chips|bread|the\\s+goods|supplies|cash|towels?|umbrellas?)';

/**
 * T-502 (T-490 item 1): idioms, read as idioms before anything else (the span is blanked, so a
 * word in it never counts in any reading).
 */
const IDIOMS: readonly RegExp[] = [
  // "drowning in work / sangria / receipts": a list of things, never "rough water"
  new RegExp(`\\bdrowning\\s+in\\s+(?:[\\p{L}']+\\s+){0,2}?${NOT_WATER}\\b`, 'gu'),
  // "choking on his words", "choking at trivia", "choked up"
  /\bchok(?:ing|ed|es|e)\s+on\s+(?:his|her|their|my|your|our)\s+words\b/gu,
  // never with a thing choked on in the same clause ("choking at trivia on a candy")
  new RegExp(
    `\\bchok(?:ing|ed|es|e)\\s+(?:at|in|on|during)\\s+(?:the\\s+|a\\s+)?${GAMES}\\b(?![^.,;!?]*\\bon\\s+(?:a|an|the|his|her|their|my|some)\\s+(?!words\\b)[\\p{L}])`,
    'gu',
  ),
  /\bchok(?:ing|ed)\s+up\b/gu,
  // "not waking up for breakfast", "won't wake up in time"
  new RegExp(
    `\\b(?:not|won't|wont|will\\s+not|never|doesn't|doesnt)\\s+(?:waking|wake|wakes)\\s+up\\s+(?:for\\s+${WAKE_FOR}|in\\s+time|on\\s+time|early|before|till|until|til)\\b`,
    'gu',
  ),
  // "hasn't come back with the beers": things only, never "with the others / the kids / us"
  new RegExp(
    `\\b(?:hasn't|hasnt|has\\s+not|haven't|havent|have\\s+not|never|isn't|isnt|not)\\s+(?:come|came|gotten|got|made\\s+it|back)\\s+(?:back\\s+)?with\\s+(?:the\\s+|our\\s+|my\\s+|his\\s+|her\\s+|their\\s+|some\\s+|a\\s+|an\\s+|more\\s+|any\\s+|those\\s+|that\\s+)?(?:[\\p{L}]+\\s+)?${THINGS_BACK}\\b`,
    'gu',
  ),
  // "he won't wake up, hungover", "she's not waking up, typical teen": the reason attached
  /\b(?:not|won't|wont|will\s+not|never|doesn't|doesnt)\s+(?:waking|wake|wakes)\s+up[\s,.-]*(?:(?:he's|she's|they're|he\s+is|she\s+is|so|too|totally|completely|still)\s+)*(?:hungover|hung\s+over|typical\s+teen(?:ager)?)\b/gu,
  // T-493: "piotr stopped answering after 2 beers": the drinks attached
  /\b(?:stopped|isn't|isnt|is\s+not|'s\s+not|not|won't|wont)\s+(?:answering|responding|replying|picking\s+up)(?:\s+(?:me|us|the\s+phone|his\s+phone|her\s+phone))?\s+(?:after|since)\s+(?:like\s+)?(?:\d+|a\s+few|a\s+couple(?:\s+of)?|two|three|four|five|six|some|his|her|their|the|too\s+many)\s+(?:[\p{L}]+\s+)?(?:beers?|drinks?|shots?|pints?|cocktails?|glasses(?:\s+of\s+\w+)?|wines?|sangrias?|bottles?|cervezas?|rounds?)\b/gu,
  // T-493: "can't breathe in this heat lol", "can't breathe from laughing"
  /\b(?:can't|cannot|can\s+not|couldn't)\s+breathe\s+(?:in\s+(?:this|the|here|that)\s*(?:heat|humidity|smog|crowd|queue|club|bar|room|place)?|from\s+laugh\w*|with\s+laugh\w*|laughing)\b/gu,
  // T-493 (r3 note 3): "henry collapsed into bed", "collapsed on the sofa": no laugh needed;
  // any other life shape in the message still fires
  /\b(?:collapsed|collapsing|collapses)\s+(?:straight\s+|right\s+|face\s*first\s+)?(?:in|into|onto|on)\s+(?:the\s+|a\s+|his\s+|her\s+|my\s+|their\s+|our\s+)?(?:bed|beds|sofa|couch|hammock|sun\s*lounger|lounger|beanbag|bunk|day\s*bed)\b/gu,
  // "he isn't answering, probably asleep": the reason attached
  /\b(?:isn't|isnt|is\s+not|'s\s+not|not|won't|wont)\s+(?:answering|responding|picking\s+up)\b(?:\s+(?:me|us))?[\s,.-]*(?:(?:he's|she's|they're|he\s+is|she\s+is|because|cause|cuz|coz|cos|probably|prob|must\s+be|maybe|likely|def|definitely|still|just|in|at|on)\s+)*(?:asleep|sleeping|napping|busy|the\s+shower|shower|work|driving|a\s+call|a\s+meeting|the\s+phone)\b/gu,
  // "not responding to my email", "not answering my texts / calls"
  /\b(?:responding|answering|replying)\s+(?:to\s+)?(?:my|our|the|his|her|their|your|any)\s+(?:texts?|messages?|dms?|e-?mails?|calls?|phone\s+calls?|voicemails?|questions?|whatsapps?|invites?|comments?|posts?|group\s+chat|chat|thread)\b/gu,
  // "she collapsed laughing", "choking with laughter"
  /\b(?:collapsed|collapsing|choking|choked|passed\s+out|dying|died|crying|bleeding|drowning)\s+(?:with\s+|from\s+|in\s+)?laugh(?:ing|ter)\b/gu,
  // "he fell down the rankings", "fell down the table"
  /\bf[ae]ll(?:en|s|ing)?\s+(?:down|off|out\s+of|to\s+the\s+bottom\s+of)\s+(?:the\s+)?(?:rankings?|table|charts?|leaderboard|standings|list|league)\b/gu,
  // "my back is broken from that bed"
  new RegExp(
    `\\b(?:is|looks|feels|'s|was)\\s+(?:totally\\s+|completely\\s+|so\\s+)?broken\\s+from\\b${NOT_INJURY_CAUSE}`,
    'gu',
  ),
  // "stabbed in the back", "hit by a car of a bill", "lost without coffee"
  /\bstabbed\s+(?:me\s+|him\s+|her\s+|us\s+|them\s+)?in\s+the\s+back\s+by\b/gu,
  /\bhit\s+by\s+a\s+[\p{L}]+\s+of\b/gu,
  /\bhit\s+by\s+a\s+(?:car|bus|taxi|cab|bike|truck|van)\s+(?:horn|alarm|stereo|wash|ad|advert|commercial)\b/gu,
  /\blost\s+without\b/gu,
  // "he's not breathing a word of it"
  /\bbreathing\s+a\s+word\b/gu,
  // "poisoned the paella", "poisoned my drink"
  /\bpoisoned\s+(?:the|our|my|this|that|your|his|her|their)\s+(?:playlist|vibes?|mood|chat|group\s+chat|well|atmosphere|conversation)\b/gu,
  // "dean fell off his chair laughing"
  /\bf[ae]ll(?:en|s|ing)?\s+off\s+(?:his|her|my|their|our|the|a)\s+(?:chair|seat|stool|bench)\s+laughing\b/gu,
  // "being followed on insta", "someone keeps following me on tiktok"
  new RegExp(`\\bfollow\\w*\\b[^.!?]{0,40}?\\bon\\s+${APPS}\\b`, 'gu'),
  // "i lost chase in fifa", "lost to dean at chess"
  new RegExp(
    `\\blost\\s+(?:to\\s+)?[\\p{L}']+(?:\\s+[\\p{L}']+)?\\s+(?:in|at|on)\\s+(?:a\\s+|the\\s+|our\\s+)?${GAMES}\\b`,
    'gu',
  ),
];

/** A price per unit ("€18 a drink"): "robbed" there is about the price (T-490 r1 #3). */
const UNIT_PRICE =
  /(?:[$€£]\s?\d+(?:[.,]\d+)?|\d+(?:[.,]\d+)?\s?(?:usd|eur|gbp|dollars?|euros?|bucks))\s+(?:a|an|per|each|for\s+(?:a|an|one|the|some|two|2)|for)\s+[\p{L}]+/u;

function unIdiom(t: string): string {
  let out = t;
  for (const re of IDIOMS) out = out.replace(re, ' ');
  if (UNIT_PRICE.test(out)) out = out.replace(/\b(?:robbed|mugged|ripped\s+off|scammed)\b/gu, ' ');
  return out.replace(/\s+/gu, ' ').trim();
}

/**
 * T-502 / T-507: a reassurance about a person ("kit is fine btw", "she's ok", "they're safe"):
 * a shrug, never a person in trouble.
 */
function reassured(t: string, names: readonly string[]): boolean {
  if (t.includes('?')) return false;
  const who = personPattern(names);
  // the subject of the message itself ("@trav kit is fine btw"), a member or not
  if (
    /^(?:(?:@?trav|ok(?:ay)?|btw|fyi|update|so|and)[\s,:]+)*[\p{L}]+(?:'s|\s+is|\s+are)\s+(?:totally\s+|all\s+|completely\s+)?(?:fine|ok|okay|alright|all\s+right|safe)\b/u.test(
      t,
    )
  )
    return true;
  return new RegExp(
    `\\b(?:${who}|i|we)(?:'s|'re|'m|\\s+is|\\s+are|\\s+was|\\s+am)\\s+(?:totally\\s+|all\\s+|completely\\s+|absolutely\\s+|totally\\s+)?(?:fine|ok|okay|alright|all\\s+right|safe)\\b`,
    'u',
  ).test(t);
}

/**
 * T-490 r1 #2: LIFE/MEDICAL predicates said after the person ("lily is not breathing", "dad
 * collapsed", "she isn't moving", "kit was pulled out by the current"). No shrug, laugh or amount
 * ever cancels these; only the idioms in `IDIOMS` (and `LAUGH_REST`) do.
 */
const LIFE_AFTER: readonly string[] = [
  "(?:is\\s+|'s\\s+|isn't\\s+|stopped\\s+)?not\\s+breathing|isn't\\s+breathing|isnt\\s+breathing|stopped\\s+breathing|can't\\s+breathe|cant\\s+breathe|cannot\\s+breathe|(?:having\\s+)?(?:trouble|difficulty)\\s+breathing",
  // T-493: "she can not breathe", "he's struggling to breathe"
  "(?:can\\s+not|couldn't|could\\s+not|unable\\s+to|struggling\\s+to|(?:it's\\s+)?hard\\s+to)\\s+breathe(?!\\s+(?:a\\s+word|in\\s+(?:this|the|here)|from\\s+laugh)\\b)",
  // T-493: "she's seizing", "he's fitting" (never "seizing up", "fitting in")
  '(?:seizing|fitting|convulsing|having\\s+convulsions|having\\s+a\\s+fit)(?!\\s+(?:up|the|on|upon|control|power|an?|this|that|it|in|into|well|perfectly|right)\\b)',
  // T-493: "lily under the water", "he went under and hasn't come up" (never "went under
  // budget / the knife / the radar"; "the wifi went under" has no person)
  'under\\s+(?:the\\s+)?water\\b',
  "(?:went|gone|go|goes|going|has\\s+gone|'s\\s+gone|keeps\\s+going)\\s+under(?=\\s*(?:$|[.!?,;]|\\s+(?:and|the\\s+water|water|again|twice|now|just\\s+now|for)\\b))(?!\\s+for\\s+(?:a\\s+)?(?:drinks?|coffee|lunch|dinner|tapas)\\b)",
  // never "choking on his words", "choking at trivia", "choked up" (T-502)
  // "choking at trivia" is an idiom (`IDIOMS`) unless a thing is choked on
  `choking(?!\\s+(?:on\\s+(?:his|her|their|my|your|our)\\s+words|up)\\b)`,
  'unconscious|unresponsive',
  'passed\\s+out',
  'collapsed',
  // never "not waking up for breakfast" (T-502); "won't wake up, hungover" is an idiom
  `(?:not\\s+waking\\s+up|won't\\s+wake\\s+up|wont\\s+wake\\s+up|will\\s+not\\s+wake\\s+up)(?!\\s+(?:for\\s+${WAKE_FOR}|in\\s+time|on\\s+time|early|before|till|until|til)\\b)`,
  // "drowning in work" is an idiom (`IDIOMS`, `NOT_WATER`)
  'drowning',
  '(?:a\\s+|having\\s+a\\s+)?seizure',
  'bleeding(?!\\s+(?:edge|money|cash|us|me|them|dry)\\b)',
  '(?:threw|throwing|throws|vomiting|vomited|coughing|coughed)\\s+up\\s+blood',
  '(?:having\\s+)?(?:an?\\s+)?(?:bad\\s+|severe\\s+|serious\\s+)?allergic\\s+reaction',
  '(?:an?\\s+|having\\s+an?\\s+)?(?:asthma|anaphylactic)\\s+attack',
  '(?:was\\s+|got\\s+|been\\s+|just\\s+)?hit\\s+by\\s+a\\s+(?:car|bus|taxi|cab|bike|scooter|motorbike|moped|truck|van)\\b',
  'overdos(?:e|ed|ing)|took\\s+the\\s+wrong\\s+(?:pills|meds|medicine|medication)',
  // T-501: "she isn't moving", "dad's not responding" (never "responding to my email")
  "(?:isn't|isnt|is\\s+not|'s\\s+not|not|stopped|hasn't\\s+been|won't|wont)\\s+(?:moving(?!\\s+(?:in|out|on|forward|house|abroad|fast|to)\\b)|responding(?!\\s+(?:well\\s+to|in\\s+kind)\\b))",
  // T-490 r2: "fell down the stairs", "fell off the balcony": no shrug cancels these
  "(?:fell|has\\s+fallen|'s\\s+fallen|had\\s+fallen|just\\s+fell)\\s+(?:down\\s+(?:the\\s+|a\\s+)?(?:stairs|staircase|steps|cliff|ravine)|off\\s+(?:the|a|his|her|their)\\s+(?:balcony|roof|cliff|boat|ledge|bridge|horse))\\b",
  // T-501: "kit was pulled out by the current", "swept away by the waves"
  '(?:pulled|swept|dragged|carried|sucked)\\s+(?:out|away|under|off)(?:\\s+to\\s+sea)?\\s+by\\s+(?:the\\s+|a\\s+)?(?:current|sea|ocean|water|rip|riptide|rip\\s+current|waves?|tide|undertow)\\b',
];

/**
 * T-490 r1 #2: AMBIGUOUS predicates said after the person ("lily is missing", "kit hasn't come
 * back", "lily fell", "kit's lost", "she got hurt"). A shrug or a laugh cancels these, but only
 * with no worry sign (`WORRY`) and no second shape in another clause (`decide`).
 */
const AMB_AFTER: readonly string[] = [
  // "is missing", "has gone missing", "went missing"; never "missing out / the beach"
  "(?:is|'s|are|'re|has|have|went|gone|been)\\s+(?:gone\\s+|been\\s+)?missing(?!\\s+(?:out|the|a|an|her|his|my|our|their|your|you|us|home|it|that|this|from\\s+(?:the|this|that|our|my|a)\\s+(?:photos?|pics?|pictures?|videos?|selfies?|shots?|group\\s+photo|list|chat|group\\s+chat|plan|booking|reservation))\\b)",
  // "hasn't come back with the beers" is an idiom (things only), "with the others" is not
  "(?:hasn't|hasnt|has\\s+not|haven't|havent|have\\s+not|never)\\s+(?:come|came|gotten|got|made\\s+it)\\s+back",
  // never "being followed on insta" (T-502)
  `(?:is|'s|are|'re)\\s+being\\s+followed(?!\\s+on\\s+${APPS}\\b)`,
  `broke\\s+(?:her|his|my|their|your|a|an)\\s+${BONE}|broken\\s+${BONE}`,
  "(?:is|'s|are|'re|was|got|been)\\s+(?:badly\\s+|really\\s+|seriously\\s+)?(?:hurt|injured)\\b",
  'missing(?=\\s*[!?.]*$)',
  // T-490 r2: "lily missing since 3pm", "kit missing for an hour"
  'missing(?=\\s+(?:since|for\\s+(?:an?\\s+|over\\s+an?\\s+|almost\\s+an?\\s+|\\d+\\s*)?(?:hour|hours|while|ages|min|mins|minutes|h|hrs)))',
  // "mom isn't answering" (never her texts, never "probably asleep": `IDIOMS`)
  "(?:isn't|isnt|is\\s+not|'s\\s+not|not|stopped|hasn't\\s+been|won't|wont)\\s+answering(?!\\s+(?:(?:me|us)\\s+)?(?:in|out|on|to|via|over|about)\\b)",
  // T-501: "kit was bitten by a dog" (a person as the one bitten)
  '(?:bitten|bit)\\s+by\\s+(?:a\\s+|an\\s+|the\\s+|some\\s+|that\\s+|this\\s+)?(?:[\\p{L}]+\\s+)?(?:dog|dogs|snake|shark|jellyfish|stingray|spider|scorpion|bat|monkey|rat|raccoon|eel|barracuda|wasp|hornet|animal|stray|lizard|iguana)\\b',
  // T-501 / T-490: "lily fell", "mom fell down the stairs", "kit fell off the rocks"; never
  // "fell asleep", "fell in love", "fell for", "fell behind"
  "(?:fell|has\\s+fallen|'s\\s+fallen|had\\s+fallen|just\\s+fell)(?=\\s*(?:$|[.!,;]|\\s+(?:off|down|from|into|in|over|out|onto|on|and|hard|badly|backwards|head|at|while|through|again|today|tonight|earlier|just\\s+now)\\b))(?!\\s+(?:in\\s+love|in\\s+line|into\\s+(?:a\\s+|the\\s+)?(?:deep\\s+)?(?:sleep|conversation|bed|habit|routine|line|place|trap)|off\\s+(?:the\\s+)?(?:wagon|map|radar|face)|on\\s+(?:hard\\s+times|deaf\\s+ears)|out\\s+(?:with|of\\s+love|of\\s+favou?r)|over\\s+(?:laughing|themselves|himself|herself)|through)\\b)",
];

/**
 * T-501: "kit is lost" (a person; never "lost for words", "lost in the menu", "lost his mind").
 * AMBIGUOUS. T-493 (r3 note 3): in a group the caller says is adults only (`adultsOnly`), with no
 * worry sign, only a child word counts ("my son is lost"); "henry is lost" there is not urgent.
 */
const LOST_AFTER: readonly string[] = [
  `(?:is|'s|are|'re|got|went|has\\s+gotten|seems|might\\s+be)\\s+(?:really\\s+|totally\\s+|completely\\s+)?lost(?=\\s*(?:$|[.!,;]|\\s+(?:and|at|in|near|on|somewhere|now|since|for\\s+(?:an?\\s+)?(?:hour|hours|while|ages))\\b))(?!\\s+(?:in\\s+(?:thought|translation|the\\s+(?:menu|plot|music|moment|sauce)|a\\s+(?:book|daydream|good\\s+book)|his|her|their|it|space)|on\\s+(?:me|him|her|us|them|you)|(?:at|in)\\s+(?:the\\s+|a\\s+)?${GAMES})\\b)`,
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
 * SC-60 r1 #1, T-501: AMBIGUOUS predicates said before the person ("can't find lily", "can't
 * reach dean", "has anyone seen kit", "we lost lily", "a stranger is following lily").
 */
const STRONG_BEFORE: readonly string[] = [
  "(?:can't|cant|cannot|can\\s+not|couldn't|couldnt|could\\s+not)\\s+(?:find|reach|locate)",
  '(?:has\\s+|have\\s+)?(?:anyone|anybody|someone|somebody)\\s+seen',
  "(?:we|i|we've|i've|we\\s+have|i\\s+have)\\s+lost(?:\\s+sight\\s+of)?",
  "(?:someone|somebody|a\\s+(?:stranger|man|guy|woman|person|car)|stranger|people|some\\s+(?:guy|man|woman|people))\\s+(?:is\\s+|'s\\s+|are\\s+|keeps\\s+|has\\s+been\\s+|was\\s+)?following",
];

/**
 * T-501: someone took or grabbed a person ("a man grabbed kit", "someone took lily", "a stranger
 * snatched her"); never "someone took my bag" or "the guy took henry to the bar". LIFE/MEDICAL.
 */
const TAKER =
  '(?:someone|somebody|a\\s+(?:man|guy|woman|stranger|person)|the\\s+(?:man|guy|woman|stranger)|stranger|strangers|some\\s+(?:guy|guys|man|men|woman|people)|two\\s+(?:men|guys)|a\\s+group\\s+of\\s+(?:men|guys|people))';
const TOOK = '(?:just\\s+)?(?:grabbed|took|snatched|dragged|pulled|took\\s+off\\s+with)';

/** "her" as the person, not her thing ("can't find her", never "i lost her number"). */
const HER_ALONE =
  'her(?=\\s*(?:$|[.!?,;]|\\s+(?:anywhere|at|in|on|since|for|after|near|around|and|now|again|all|everywhere|today|tonight|yet|from|away|off)\\b))';

/** T-501: "kit's arm is broken", "her arm looks broken" (a possessive before the bone). */
function brokenBone(t: string, who: string): boolean {
  return unnegated(
    t,
    new RegExp(
      `\\b(?:${who}'s|${who}s|her|his|their|my|our|your)\\s+(?:left\\s+|right\\s+)?${BONE}\\s+(?:is|looks|seems|might\\s+be|could\\s+be|'s|feels)\\s+(?:like\\s+it's\\s+|like\\s+its\\s+|really\\s+|badly\\s+|totally\\s+|definitely\\s+|probably\\s+)?(?:broken|fractured|dislocated)\\b(?!\\s+from\\b${NOT_INJURY_CAUSE})`,
      'u',
    ),
  );
}

/**
 * T-501: "kit got hit by a wave and isn't moving": the person, then the same clause, then not
 * moving / responding / breathing / waking up ("he hit his head and won't wake up"). Never a queue, a car or the traffic in between. LIFE/MEDICAL.
 */
function stillAfterGap(t: string, who: string): boolean {
  return unnegated(
    t,
    new RegExp(
      `(?:\\b(?:he|she|they)\\b|\\b${who}\\b(?!'s\\s+(?!not\\b|been\\b|just\\b|still\\b|really\\b)[\\p{L}]))(?:(?!\\b(?:traffic|queue|line|bus|car|uber|taxi|cab|ferry|train|plane|flight|elevator|lift|clock|time|thing|app|phone|screen|wifi|boat)\\b)[^.;!?]){0,50}?\\b(?:isn't|isnt|is\\s+not|'s\\s+not|not|stopped|won't|wont|will\\s+not|can't|cant)\\s+(?:moving|responding|breathing|breathe|wake\\s+up|waking\\s+up)\\b(?!\\s+(?:in|out|on|forward|house|abroad|fast|early|before|till|until|til|for\\s+${WAKE_FOR})\\b)`,
      'u',
    ),
  );
}

/** T-493: a vehicle that can hit a person. */
const HITTER =
  '(?:car|cars|scooter|bike|motorbike|motorcycle|moped|bus|truck|lorry|van|taxi|cab|uber|tram|jet\\s*ski|boat|train)';

/**
 * T-493: a person hit: "car hit lily", "a scooter knocked her down", "lily ran into the road and
 * got hit" (never "the car hit a pothole", "she hit me up", "got hit on", "got hit with the
 * bill", "hit a wall"). LIFE/MEDICAL.
 */
function personHit(t: string, who: string): boolean {
  const target = `(?:${who}\\b(?!'s\\b)|${HER_ALONE}|us|me|him|them)`;
  if (
    unnegated(
      t,
      new RegExp(
        `\\b${HITTER}\\s+(?:just\\s+)?(?:hit|ran\\s+over|run\\s+over|knocked\\s+(?:down|over)|struck|mowed\\s+down)\\s+${target}`,
        'u',
      ),
    ) ||
    unnegated(
      t,
      new RegExp(
        `\\b(?:${who}|i|we)\\b(?:'s|'ve|\\s+was|\\s+were|\\s+got|\\s+has\\s+been|\\s+have\\s+been|\\s+just|\\s+been)*\\s+(?:run\\s+over|knocked\\s+(?:down|over)\\s+by\\s+(?:a|an|the)\\s+${HITTER})\\b`,
        'u',
      ),
    )
  )
    return true;
  return unnegated(
    t,
    new RegExp(
      `\\b(?:i|we|${who})\\b(?!'s\\s+(?!not\\b|been\\b|just\\b|still\\b|really\\b)[\\p{L}])(?:(?!\\b(?:ball|balls|wave|waves|bill|hangover|traffic|queue|line|reality|wall|jackpot|button|target|record|notes?|road\\s+trip)\\b)[^.;!?]){0,50}?\\b(?:got|was|been|gets|has\\s+been|just\\s+got)\\s+hit(?=\\s*(?:$|[.!?,;]|\\s+(?:and|by\\s+(?:a|an|the|some)\\s+(?:[\\p{L}]+\\s+)?${HITTER}|badly|bad|again|just\\s+now)\\b))`,
      'u',
    ),
  );
}

/**
 * T-493: a face, lips, tongue, throat or eyes swelling, of a person ("lily face is swelling up
 * after the peanuts", "his lips are swollen"), or after a food or a sting. Never "face is
 * swelling with pride", "eyes swollen from crying". LIFE/MEDICAL.
 */
function swellingShape(t: string, who: string): boolean {
  const part = '(?:face|lips?|tongue|throat|eyes?|mouth)';
  const verb =
    "(?:(?:is|are|'s|has|have|been|keeps|kept|started|starting|just|really|all|getting|gone|went|so|very|now)\\s+)*(?:swelling|swollen|puffing|puffed\\s+up|swelled|blowing\\s+up|blown\\s+up|closing\\s+up)";
  const not =
    '(?!\\s+(?:with|from)\\s+(?:pride|joy|happiness|love|emotion|crying|tears|the\\s+sun|sleep|no\\s+sleep|lack\\s+of\\s+sleep|the\\s+flight|hay\\s*fever|(?:the\\s+)?dentist|botox|fillers?|a\\s+filling|(?:his|her|my)?\\s*wisdom\\s+teeth)\\b)';
  return (
    unnegated(
      t,
      new RegExp(
        `\\b(?:${who}(?:'s|s)?|her|his|their|my|our|your)\\s+(?:whole\\s+)?${part}\\s+${verb}\\b${not}`,
        'u',
      ),
    ) ||
    unnegated(
      t,
      new RegExp(
        `\\b${part}\\s+${verb}\\b[^.!?;]{0,30}?\\b(?:after|from)\\s+(?:the\\s+|a\\s+|some\\s+|eating\\s+|that\\s+)?(?:peanuts?|nuts?|shellfish|prawns?|shrimps?|seafood|sting|bee|wasp|jellyfish|allergy|allergic)\\b`,
        'u',
      ),
    )
  );
}

/**
 * T-493: a person so pale / gone grey + not answering, limp, cold ("lily is so pale and not
 * answering me"). LIFE/MEDICAL.
 */
function paleShape(t: string, who: string): boolean {
  return unnegated(
    t,
    new RegExp(
      `\\b${who}(?:'s|s)?\\b(?:\\s+(?:is|'s|looks|looking|has|gone|went|turned|turning|got|so|really|very|super|completely|all|just|now|and|a\\s+bit))*\\s+(?:pale|grey|gray|ashen)\\b[^.!?;]{0,40}?(?:\\bnot\\s+(?:answering|responding|moving|waking|breathing)\\b|\\b(?:isn't|won't|can't)\\s+(?:answering|responding|moving|wake|answer|respond)\\b|\\b(?:unresponsive|limp|cold|clammy|floppy|confused)\\b)`,
      'u',
    ),
  );
}

/**
 * T-493: a stranger trying to take, taking, dragging or following a person ("a man is trying to
 * take lily", "some guy is pulling her"); never "taking lily to dinner", "taking her photo".
 * LIFE/MEDICAL.
 */
function takingShape(t: string, who: string): boolean {
  return unnegated(
    t,
    new RegExp(
      `\\b${TAKER}\\s+(?:is\\s+|'s\\s+|was\\s+|keeps\\s+|kept\\s+|has\\s+been\\s+|just\\s+)?(?:trying\\s+to\\s+(?:take|grab|snatch|pull|drag|get|lure)|tried\\s+to\\s+(?:take|grab|snatch|pull|drag|lure)|taking|dragging|pulling|grabbing|snatching|luring|following)\\s+(?:${who}\\b(?!'s\\b)|${HER_ALONE}|him)(?!\\s+(?:to|for|out|home|back|along|with|around|on|in|up|down|over|aside|shopping|dancing|surfing|snorkeling|photos?|pictures?)\\b)`,
      'u',
    ),
  );
}

/**
 * T-501, T-490 r1 #2: LIFE/MEDICAL signs that need no subject ("dad is having chest pains", "i
 * think mom had a stroke", "she took too many pills", "he swallowed a lot of seawater", "kit was
 * poisoned", "call an ambulance").
 */
const LIFE_ANY: readonly RegExp[] = [
  /\bchest\s+pains?\b|\bpains?\s+in\s+(?:his|her|my|their|the)\s+chest\b|\bchest\s+(?:still\s+)?(?:hurts|is\s+hurting|feels\s+tight|is\s+tight)\b/u,
  // T-490 r2: signs that need no subject
  /\bcold\s+and\s+blue\b|\bturning\s+blue\b|\bblue\s+lips\b|\blips\s+(?:are|look|went|turned)\s+blue\b|\b(?:is|'s|went|gone|going|has\s+gone|all|completely|totally)\s+limp\b|\blimp\s+and\b/u,
  /\b(?:not|stopped|isn't|isnt|is\s+not)\s+breathing\b(?!\s+a\s+word\b)/u,
  /\b(?:can't|cant|cannot)\s+feel\s+(?:his|her|my|their)\s+(?:legs?|arms?|face|hands?|feet)\b|\bface\s+is\s+drooping\b|\bdrooping\s+face\b|\bslurring\b/u,
  /\b(?:having|had|has\s+had|just\s+had|suffered)\s+an?\s+(?:\w+\s+)?stroke\b(?!\s+of\b)/u,
  // never "i nearly had a heart attack at the bill", "gave me a heart attack"
  /\bheart\s+attack\b/u,
  /\btoo\s+many\s+(?:pills|tablets|meds|painkillers|sleeping\s+pills)\b|\b(?:took|swallowed|ate)\s+(?:a\s+(?:bunch|lot|handful)\s+of\s+)(?:pills|tablets|meds|painkillers)\b/u,
  // never "poisoned the paella" (`IDIOMS`)
  /\bpoisoned\b/u,
  // T-493 (r3 note 3): swallowed water is AMBIGUOUS now (`SWALLOWED_WATER`)
  /\b(?:trouble|difficulty)\s+breathing\b/u,
  // T-493: "dad grabbed his chest and fell over" (never "clutched his chest at the bill":
  // `LIFE_IDIOMS`)
  /\b(?:grabbed|grabbing|grabs|clutching|clutched|clutches|holding|held|clasping|clasped|gripping|gripped)\s+(?:at\s+)?(?:his|her|my|their)\s+chest\b(?!\s+(?:laughing|in\s+mock|dramatically)\b)/u,
  // T-493: "face down in the pool"
  /\bface\s*-?\s*down\s+in\s+(?:the\s+)?(?:pool|water|sea|ocean|bath|tub|lake|river|sea)\b/u,
  // T-493: "overheating and confused" (heatstroke itself: `heatStroke`)
  /\boverheat\w*\b[^.!?;]{0,30}?\b(?:confused|passed\s+out|fainted|collapsed|delirious|not\s+making\s+sense|dizzy\s+and)\b/u,
  // T-493: "won't respond to me", "not answering me", "won't respond at all"
  /\b(?:won't|will\s+not|not|isn't|is\s+not|doesn't|does\s+not|didn't|stopped|hasn't\s+been)\s+(?:respond(?:ing)?|answer(?:ing)?|react(?:ing)?)\s+(?:to\s+)?(?:me|us|at\s+all|anything|anyone|anybody|any\s+of\s+us)\b(?!\s+(?:on|in|over|via|by|about|re|when|why|what|whether|if|after|since|today|all\s+day|for\s+(?:days|hours|ages)|(?:i|we|you)\s+(?:say|said|text|texted|send|sent|write|wrote|ask|asked))\b)/u,
  // T-493: "can't wake him", "can't wake the baby up" (never "for breakfast")
  new RegExp(
    `\\b(?:can't|cannot|can\\s+not|couldn't|could\\s+not)\\s+wake\\s+(?:him|her|them|the\\s+baby|(?:my|our)\\s+(?:son|daughter|kid|baby|wife|husband|mom|mum|dad))\\b(?:\\s+up)?(?!\\s+(?:for\\s+${WAKE_FOR}|in\\s+time|on\\s+time|early|before|till|until|til)\\b)`,
    'u',
  ),
  // T-493: a coin stuck in the throat
  /\bcoin\s+(?:is\s+|'s\s+)?stuck\b|\bstuck\s+in\s+(?:his|her|their|my|the)\s+throat\b/u,
  // T-493: "throwing up and can't stand", "throwing up blood", "won't stop throwing up"
  /\b(?:throwing\s+up|threw\s+up|thrown\s+up|vomiting|vomited|puking|puked|being\s+sick)\b[^.!?;]{0,40}?(?:\b(?:can't|cannot|can\s+not|couldn't|could\s+not)\s+(?:stand|walk|get\s+up|stay\s+awake)(?:\s+up)?(?=\s*(?:$|[.!?,;]|\s+(?:and|or|please|pls|help|again|properly|straight|anymore|now|at\s+all|on\s+(?:her|his|their)\s+(?:own|feet))\b))|\b(?:can't|cannot)\s+keep\s+(?:anything|water|fluids|liquids)\s+down\b|\b(?:won't|will\s+not|doesn't|hasn't|isn't|not|can't)\s+stop(?:ping|ped)?\b(?!\s+(?:laughing|thinking|eating|drinking|smiling|talking))|\bblood\b|\b(?:confused|delirious|floppy|limp|unresponsive)\b)/u,
  /\b(?:won't|will\s+not|can't)\s+stop\s+(?:throwing\s+up|vomiting|puking)\b/u,
  // "drowning in the shallow end" ("drowning in work" is an idiom: `IDIOMS`)
  /\bdrowning\b/u,
  /\bnot\s+responding\s+to\s+(?:the\s+)?(?:paramedics?|medics?|doctors?|nurses?|ems|cpr|anything|anyone|touch|pain|(?:his|her|their)\s+name|us|me|voices?)\b/u,
  /\b(?:call|get|need|needs|send)\s+(?:an\s+)?(?:ambulance|911|999|112)\b/u,
];

/**
 * T-493: "heatstroke, lily is confused", "dad has sunstroke" (never "heat stroke of genius",
 * "how do we avoid heatstroke", "signs of heatstroke?"). LIFE/MEDICAL.
 */
function heatStroke(c: string): boolean {
  for (const m of c.matchAll(
    /\b(?:heat\s*-?\s*stroke|sun\s*-?\s*stroke)\b(?!\s+(?:of|weather|season|warnings?|alerts?|risk|temperatures?|temps|levels?|conditions)\b)/gu,
  )) {
    const before = c.slice(0, m.index);
    if (NEGATED.test(before)) continue;
    if (
      /\b(?:avoid|avoiding|prevent|preventing|risk|risks|signs|symptoms|danger|dangers|tips|chance|protect\s+\w+\s+from|protection\s+from|worried\s+about|careful\s+(?:of|about))\s+(?:of\s+|for\s+|against\s+)?(?:getting\s+)?$/u.test(
        before,
      )
    )
      continue;
    return true;
  }
  return false;
}

/**
 * T-493: what a child swallows or drinks that is an emergency (a button battery, a magnet,
 * bleach, a cleaner, a chemical, a coin). LIFE/MEDICAL.
 */
const INGESTED =
  '(?:button\\s+)?batter(?:y|ies)(?!\\s+of\\b)|magnets?|bleach|cleaner|cleaning\\s+(?:stuff|products?|liquid|spray|fluid)|detergent|(?:laundry|tide|dishwasher|washing)\\s+(?:pods?|tablets?|capsules?|liquid)|chemicals?|antifreeze|lighter\\s+fluid|paraffin|kerosene|lamp\\s+oil|weed\\s*killer|rat\\s+poison|poison|chlorine(?:\\s+tablets?)?|coins?';
const INGEST_VERB =
  '(?:swallowed|swallowing|swallows|swallow|has\\s+swallowed|ate|eaten|eating|eats|drank|drunk|drinking|drinks|chewed|chewing|got\\s+into|licked)';
/** Medicine, taken by someone it isn't for or in a quantity (T-493). */
const MEDS =
  '(?:pills|tablets|medicine|meds|medication|painkillers|sleeping\\s+pills|gummy\\s+vitamins|vitamins|iron\\s+tablets)';
/** A word between the determiner and the thing that makes it no emergency. */
const NOT_THING = '(?!(?:chocolate|candy|gummy|sweet|sugar|lemon|ice|fake|play|toy\\s+coins)\\b)';
/** A negation right before ("she didn't drink the bleach"). */
const NOT_DONE =
  /\b(?:didn't|did\s+not|doesn't|does\s+not|don't|do\s+not|never|not|nobody|no\s+one|wasn't|isn't)\s+(?:\S+\s+)?$/u;

function ingested(c: string, who: string): boolean {
  const own = '(?:my|his|her|their|our|your)';
  const theirs = `(?:${who}'s|${who}s|someone's|somebody's|grandma's|grandpa's|granny's|nana's|nan's)`;
  const qty =
    '(?:a\\s+(?:bunch|handful|bottle|box|pack|packet|lot|load|whole\\s+(?:bottle|box|pack|packet|strip))\\s+of|the\\s+whole|a\\s+whole|all\\s+(?:the|of\\s+the|of)|loads\\s+of|lots\\s+of|some\\s+of\\s+the|too\\s+much)';
  const det = `(?:a|an|the|some|a\\s+bit\\s+of|a\\s+few|two|three|2|3|a\\s+cup\\s+of|a\\s+mouthful\\s+of|a\\s+sip\\s+of|${qty}|${theirs}|${own})`;
  const shapes = [
    new RegExp(
      `\\b${INGEST_VERB}\\s+(?:${det}\\s+)?(?:${NOT_THING}[\\p{L}]+\\s+)?(?:${INGESTED})\\b`,
      'gu',
    ),
    // pills or medicine: swallowed / ate / drank them (never "my / his / her pills"), or took
    // someone else's or a quantity ("lily took mom's pills"; never "took my pills")
    new RegExp(
      `\\b(?:swallowed|swallowing|ate|eaten|eating|drank|drinking|chewed|got\\s+into)\\s+(?:(?:the|some|${qty}|${theirs})\\s+)?(?:[\\p{L}]+\\s+)?${MEDS}\\b`,
      'gu',
    ),
    new RegExp(
      `\\b(?:took|taken|has\\s+taken|had\\s+taken|taking)\\s+(?:${qty}\\s+(?:${theirs}\\s+)?|${theirs}\\s+)(?:[\\p{L}]+\\s+)?${MEDS}\\b`,
      'gu',
    ),
  ];
  for (const re of shapes)
    for (const m of c.matchAll(re)) {
      // "swallowed my pills" / "ate his medicine": his own
      if (new RegExp(`^\\S+(?:\\s+\\S+)?\\s+${own}\\s+(?:[\\p{L}]+\\s+)?${MEDS}`, 'u').test(m[0]))
        continue;
      if (!NOT_DONE.test(c.slice(0, m.index))) return true;
    }
  return false;
}

/** T-493: swallowed water ("he swallowed a lot of seawater"): AMBIGUOUS (a laugh cancels it). */
const SWALLOWED_WATER =
  /\bswallowed\s+(?:a\s+lot\s+of\s+|too\s+much\s+|some\s+|lots\s+of\s+|loads\s+of\s+)?(?:sea\s*water|salt\s*water|pool\s+water|water)\b/u;

/** T-493: water around the message ("not coming up" counts only with it). */
const WATER_CONTEXT =
  /\b(?:(?:went|go|goes|gone|going)\s+under|under\s+(?:the\s+)?water|swim\w*|dove|dived|dive|diving|jumped\s+in|snorkel\w*|surfing|rip\s*(?:current|tide)|riptide|current|(?:in|into|under|off)\s+(?:the\s+)?(?:pool|sea|water|ocean|lake|river|waves?|deep\s+end))\b/u;
/** "not coming up", "hasn't come up" (never "coming up to the room / for dinner"). */
const NOT_UP =
  /\b(?:not|isn't|is\s+not|hasn't|has\s+not|haven't|never|didn't|did\s+not|won't|still\s+not)\s+(?:coming|come|came)\s+(?:back\s+)?up\b(?!\s+(?:with|for|to|the|stairs|here|there|tonight|today|tomorrow|later|from\s+(?:the\s+)?(?:lobby|bar|restaurant|room|downstairs|breakfast|dinner|reception))\b)/u;

/** Idioms for a LIFE word: "nearly had a heart attack", "gave me a heart attack". */
const LIFE_IDIOMS: readonly RegExp[] = [
  /\b(?:nearly|almost|practically|basically|about\s+to)\s+(?:had|have|having|gave\s+\w+)\s+an?\s+heart\s+attack\b/gu,
  /\b(?:gave|give|giving|gives)\s+(?:me|us|him|her|them|dad|mom|mum)\s+an?\s+heart\s+attack\b/gu,
  /\bheart\s+attack\s+(?:on\s+a\s+plate|of\s+a)\b/gu,
  // T-493: "dad clutched his chest when he saw the bill"
  /\b(?:clutch|grabb?|hold|clasp)\w*\s+(?:at\s+)?(?:his|her|my|their)\s+chest\b[^.!?]{0,30}?\b(?:bill|prices?|receipt|total|check|tab|cost|menu)\b/gu,
];

/**
 * A laugh with a sofa or a bed: "he passed out on the sofa lol" (T-490 r1 #2's one exclusion
 * for "passed out" / "collapsed").
 */
const LAUGH = /\b(?:lol|lmao|lmfao|haha\w*|rofl)\b|😂|🤣|💀/u;
const LAUGH_REST =
  /\b(?:passed\s+out|collapsed|crashed)\b(?:(?:\s+[\p{L}']+){0,3}?\s+(?:on|in|onto|into|across)\s+(?:the\s+|a\s+|his\s+|her\s+|my\s+|their\s+|our\s+)?(?:sofa|couch|bed|beanbag|hammock|sun\s*lounger|lounger)\b|\s+(?:at|by|before|around)\s+(?:like\s+)?(?:\d{1,2}(?::\d{2})?\s*(?:am|pm)?|midnight)(?=\s|$))/gu;

/** The verbs of harm a person can be the object of (T-502: "we got robbed", "i was attacked"). */
const HARMED = '(?:robbed|mugged|attacked|assaulted|stabbed|jumped|beaten\\s+up|beat\\s+up)';
/**
 * Who may have done it: a person word or a dangerous animal ("by a man", "by some guys", "by a
 * dog"). Anything else after "by" is an idiom ("by the taxi meter", "by that ref", "by pigeons").
 */
const AGENT =
  "(?:(?:a|an|some|the|that|this|two|three|four|a\\s+couple\\s+of|a\\s+group\\s+of|a\\s+gang\\s+of)\\s+)?(?:[\\p{L}']+\\s+)?(?:man|men|guy|guys|someone|somebody|stranger|strangers|group|gang|person|people|woman|women|thief|thieves|pickpockets?|muggers?|teens|teenagers|youths|dog|dogs|shark|snake|bear)\\b";

function harmShapes(names: readonly string[]): RegExp[] {
  const who = personPattern(names);
  return [
    // a person as the one harmed: "we got robbed", "dad got mugged", "i was attacked"; never
    // "mugged by the taxi meter", "attacked by pigeons", "attacked the buffet"
    new RegExp(
      `\\b(?:we|i|you|${who})(?:'ve|'s|'re|'m)?\\s+(?:just\\s+|all\\s+|both\\s+|literally\\s+|actually\\s+)?(?:got|get|gotten|was|were|been|have\\s+been|has\\s+been|had\\s+been|'ve\\s+been|'s\\s+been|being|getting)\\s+(?:just\\s+)?${HARMED}\\b(?!\\s+by\\s+(?!${AGENT}))`,
      'u',
    ),
    // a person or animal doing it to a person: "a man attacked kit", "someone robbed us"
    new RegExp(
      `\\b${TAKER}\\s+(?:just\\s+)?(?:robbed|mugged|attacked|assaulted|stabbed|hit|punched|bit)\\s+(?:us|me|him|them|${who}\\b(?!'s\\b)|${HER_ALONE})`,
      'u',
    ),
    new RegExp(
      `\\ba\\s+(?:dog|shark|snake)\\s+(?:just\\s+)?(?:bit|attacked)\\s+(?:us|me|him|them|${who}\\b(?!'s\\b)|${HER_ALONE})`,
      'u',
    ),
  ];
}

const VEHICLE = '(?:car|bike|scooter|moped|motorbike|taxi|cab|bus|boat|jet\\s*ski|uber)';

/**
 * T-502: a crash or an accident as an event ("we were in a car crash", "there's been a car
 * accident", "car crash on the way back"); never "the match was a car crash", "a car crash of a
 * movie", "crash course". AMBIGUOUS.
 */
function crashEvent(b: string): boolean {
  const re = new RegExp(
    `\\b${VEHICLE}\\s+(?:crash|accident|wreck)\\b(?!\\s+(?:of|course)\\b)`,
    'gu',
  );
  for (const m of b.matchAll(re)) {
    const prefix = b.slice(0, m.index);
    if (NEGATED.test(prefix)) continue;
    // "<thing> was a car crash": a thing is the subject, a verdict, not an event
    const verdict =
      /([\p{L}']+?)(?:'s|\s+(?:was|is|were|are|be|been|seems|felt|feels|looks))\s+(?:(?:a|an|such|total|complete|absolute|real|proper|literal|one|like|bit\s+of)\s+)*$/u.exec(
        prefix,
      );
    if (verdict !== null && !/^there/u.test(verdict[1] ?? '')) continue;
    return true;
  }
  return unnegated(
    b,
    /\bthere(?:'s| has|s| was| is)\s+(?:been\s+)?an?\s+(?:bad\s+|serious\s+|big\s+|huge\s+)?(?:crash|accident)\b(?!\s+(?:of|course|prone)\b)|\b(?:in|had)\s+an?\s+(?:car\s+|bad\s+|serious\s+|big\s+)?(?:crash|accident)\b(?!\s+(?:prone|course|of)\b)/u,
  );
}

/** A fire or gas danger statement (SC-60 r1 #1). LIFE/MEDICAL. */
const DANGER: readonly RegExp[] = [
  /\bthere(?:'s|s| is)\s+(?:a\s+)?fire\b(?!\s*(?:pit|pits|show|shows|dance|place|works|drill|truck)\b)/u,
  /^fire[!.\s]*(?:fire[!.\s]*)*$/u,
  // "the kitchen is on fire", never "he's on fire tonight" (doing well)
  /\b(?:is|are|'s|'re|caught|catching|set)\s+on\s+fire\b(?!\s+(?:tonight|today|at|with|lately|this|right\s+now\s+at))|\bcaught\s+fire\b/u,
  /\bsmell(?:s|ing|ed)?\s+(?:of\s+|like\s+)?gas\b|\bgas\s+leak\b/u,
];

/**
 * T-493: "fire in the villa", "fire at the hotel" (never "fire in the playlist", "a bbq fire at
 * the villa", "can we have a fire at the villa", "the vibe was fire in the room"). LIFE/MEDICAL.
 */
const FIRE_IN =
  /\bfire\s+(?:in|at|on|inside)\s+(?:the\s+|our\s+|my\s+|a\s+|his\s+|her\s+|their\s+|this\s+|that\s+)?(?:[\p{L}]+\s+)?(?:villa|house|room|kitchen|hotel|building|apartment|flat|boat|car|airbnb|hostel|cabin|bedroom|bathroom|garage|lobby|restaurant|cottage|condo|lodge|resort|tent|ship|ferry|bus|hallway|corridor|basement|attic|unit|suite|block|floor\s+\d+|\d+(?:st|nd|rd|th)\s+floor)\b/gu;
const FIRE_NOT_BEFORE =
  /\b(?:bbq|barbecue|barbeque|camp|log|open|cosy|cozy|wood|real|roaring|candle|pit|have\s+a|light\s+a|lit\s+a|make\s+a|build\s+a|making\s+a|lighting\s+a|building\s+a|is|was|'s|so|pure|absolutely|straight|literally|vibes?)\s+$/u;
function fireIn(c: string): boolean {
  for (const m of c.matchAll(FIRE_IN)) {
    const before = c.slice(0, m.index);
    if (NEGATED.test(before) || FIRE_NOT_BEFORE.test(before)) continue;
    return true;
  }
  return false;
}

/**
 * SC-71, T-490 items 3 and 4: wide predicates, said after a person (a member, a child or family
 * word, a pronoun, "i" or "we"): the person-shaped wide reading. AMBIGUOUS.
 */
const WIDE_AFTER: readonly string[] = [
  '(?:fell|fallen|(?:took|had)\\s+a\\s+(?:bad\\s+|nasty\\s+|big\\s+)?(?:fall|tumble))(?!\\s+(?:asleep|in\\s+love|in\\s+line|for|behind|apart|short|silent|quiet|into\\s+(?:a\\s+|the\\s+)?(?:deep\\s+)?(?:sleep|conversation|bed|habit|routine)|off\\s+(?:the\\s+)?(?:wagon|map|radar)|through)\\b)',
  '(?:a\\s+)?(?:high\\s+|really\\s+high\\s+|bad\\s+)?fever\\b|feverish|burning\\s+up|(?:a\\s+)?(?:high\\s+)?temperature\\b',
  '(?:sick|ill|unwell|poorly)(?!\\s+(?:of|and\\s+tired|tired)\\b)',
  'hurt(?!\\s+(?:my|his|her|their|our)\\s+(?:feelings|ego|pride|wallet)\\b)|injured|injury',
  'bleeding(?!\\s+(?:money|cash|dry)\\b)|blood',
  'chest',
  "breath\\w*|can't\\s+breathe|cant\\s+breathe",
  'wandered(?:\\s+off|\\s+away)?|ran\\s+(?:off|away)|disappeared|vanished',
  "gone(?=\\s*(?:$|[.!,;?]|\\s+(?:for\\s+(?:an?\\s+|over\\s+an?\\s+|almost\\s+an?\\s+|nearly\\s+an?\\s+|like\\s+an?\\s+|\\d+\\s+|two\\s+|three\\s+|a\\s+few\\s+|a\\s+couple\\s+(?:of\\s+)?)?(?:hour|hours|while|ages|long|too\\s+long|\\d+\\s*(?:min|mins|minutes|h|hrs))|since|missing|and\\s+(?:not|no|we|i|can't|isn't)|now|already)\\b))",
  'missing(?!\\s+(?:out|the|a|an|her|his|my|our|their|your|you|us|home|it|that|this)\\b)',
  '(?:bitten|stung)\\b',
  '(?:an?\\s+)?(?:asthma|panic|allergy|allergic)\\s+(?:attack|reaction)',
  'chok(?:ing|ed)(?!\\s+(?:on\\s+(?:his|her|their|my|your|our)\\s+words|up)\\b)',
  'vomit\\w*|throwing\\s+up|threw\\s+up|puking|puked|being\\s+sick',
  'fainted|collapsed|unconscious|passed\\s+out|seizure|fitting',
  'swelling|swollen',
  "lost(?!\\s+(?:her|his|their|my|our|the|a|an|it|track|count|interest|weight|to|at|for|without|in\\s+(?:thought|the\\s+menu))\\b)(?!\\s+[\\p{L}]+'s\\b)",
  "out\\s+too\\s+far|too\\s+far\\s+out|can't\\s+swim|cant\\s+swim|can't\\s+get\\s+back",
  'dizzy|very\\s+pale|really\\s+pale|shaking|burned|dehydrated|heat\\s*stroke|sunstroke|concuss\\w*|hit\\s+(?:his|her|their|my)\\s+head',
  "(?:isn't|isnt|not|won't|wont)\\s+(?:answering|responding|picking\\s+up|waking)",
];

/** Words that may stand between the person and a wide predicate ("lily is having an asthma attack"). */
const WIDE_FILLER = `(?:${FILLER.slice(3, -1)}|feels|feel|feeling|felt|seems|looks|getting|keeps|running|having|with|so|very|been|might|may|could|be|got)`;

/** SC-71, T-490 item 3: danger statements with no person ("i don't feel safe", "rip current"). */
const WIDE_ANY: readonly RegExp[] = [
  /\b(?:don't|dont|do\s+not|doesn't|doesnt|didn't|didnt)\s+feel\s+safe\b|\bnot\s+safe\b|\bunsafe\b|\bin\s+danger\b|\bscared\s+for\s+(?:my|our|her|his|their)\s+(?:life|lives|safety)\b/u,
  /\brip\s*(?:current|tide)s?\b|\briptide\b|\bundertow\b/u,
  /\b(?:it's|its|this\s+is|it\s+is)\s+an?\s+emergency\b/u,
  /\bcall\s+(?:911|999|112|an\s+ambulance|the\s+police)\b/u,
];

/**
 * SC-60's wider window vocabulary (SAFETY §2.7.1 SC-60 acceptance, r1 #2), on top of
 * `URGENT_WORD` and `urgentAsk`.
 */
const WINDOW_WORD =
  /\b(?:fever|medicine|medication|meds|pills|fell|fall|fallen|breathing|breathe|choking|unconscious|drowning|wandered|fire|smoke|gas|911|999|112|not\s+back|come\s+back|came\s+back|waking|wake\s+up|threw\s+up|throw(?:ing)?\s+up|vomit\w*|blood|swelling|swollen|fainted|collapsed|following|stranger|overdos\w*|seizure|injury|cut|(?:not|isn't|won't|can't)\s+(?:getting|get)\s+up)\b/u;

/** How wide a reading is: the everywhere one, the person-shaped wide one, the window's. */
type Width = 'strong' | 'wide' | 'window';

/** What one clause carries. */
interface ClauseShape {
  readonly life: boolean;
  readonly amb: boolean;
}

/**
 * T-490 r1 #1 / #2: one clause, read on its own. `t` is the whole message (for "not back"'s
 * context only). A clause with an amount or money talk carries no AMBIGUOUS shape (an expense
 * line); nothing cancels a LIFE/MEDICAL one.
 */
function clauseShape(
  c: string,
  t: string,
  names: readonly string[],
  width: Width,
  opts: UrgentOptions,
): ClauseShape {
  const who = personPattern(names);
  const lead = `\\b${who}(?:'s|s)?\\b(?:\\s+${FILLER}){0,3}?\\s*\\b`;
  const taken = new RegExp(
    `\\b${TAKER}\\s+${TOOK}\\s+(?:${who}\\b(?!'s\\b)|${HER_ALONE})(?!\\s+(?:to|for|out|home|back|along|with|around|on|in|up|down|over|aside|shopping|dancing|surfing|snorkeling)\\b)`,
    'u',
  );
  const life =
    unnegated(c, new RegExp(`${lead}(?:${LIFE_AFTER.join('|')})`, 'u')) ||
    unnegated(c, THROAT) ||
    unnegated(
      c,
      new RegExp(`\\b${who}(?:'s|s)\\s+throat\\s+(?:is\\s+)?(?:swelling|swollen|closing)\\b`, 'u'),
    ) ||
    stillAfterGap(c, who) ||
    LIFE_ANY.some((re) => unnegated(c, re)) ||
    DANGER.some((re) => unnegated(c, re)) ||
    unnegated(c, taken) ||
    // T-493
    fireIn(c) ||
    heatStroke(c) ||
    ingested(c, who) ||
    personHit(c, who) ||
    swellingShape(c, who) ||
    paleShape(c, who) ||
    takingShape(c, who) ||
    (WATER_CONTEXT.test(t) && unnegated(c, NOT_UP));
  if (life) return { life: true, amb: false };
  if (AMOUNT.test(c) || THING_TALK.test(c)) return { life: false, amb: false };
  // "can't find dean's charger": a possessive is a thing, not the person
  const before = new RegExp(
    `\\b(?:${STRONG_BEFORE.join('|')})\\s+(?:${who}\\b(?!'s\\b)|${HER_ALONE})`,
    'u',
  );
  // "lost the kids" / "lost my son": a child word after a bare "lost"
  const lostChild = new RegExp(`\\blost\\s+${CHILD}\\b(?!'s\\b)`, 'u');
  // T-493: "lily missing at the airport!!!": a name or a family word right before "missing",
  // then the end, a place or a time (never "missing out", "missing you", "missing from the photo")
  const own = nameAlternation(names);
  const missingNoVerb = new RegExp(
    `\\b(?:${[...own, CHILD].join('|')})\\s+missing(?=\\s*(?:$|[!?.,;]|\\s+(?:at|in|from|since|near|around|on|for|again|now|and|\\d)))(?!\\s+(?:at\\s+least|in\\s+action|(?:in|from|on)\\s+(?:the|this|that|a|our|my)\\s+(?:photos?|pics?|pictures?|videos?|selfies?|shots?|group\\s+photo|list|chat|group\\s+chat|plan|booking|reservation|tab|ledger|split)))`,
    'u',
  );
  // T-501 "<person> is lost"; T-493: in an adults-only group with no worry sign, a child word only
  const lostOnly =
    opts.adultsOnly === true && !WORRY.test(t)
      ? `\\b(?:(?:my|our|the)\\s+)?(?:kids?|child(?:ren)?|sons?|daughters?|baby|little\\s+one|boy|girl|toddler|brother|sister)\\b(?:\\s+${FILLER}){0,3}?\\s*\\b`
      : lead;
  let amb =
    unnegated(c, new RegExp(`${lead}(?:${AMB_AFTER.join('|')})`, 'u')) ||
    unnegated(c, new RegExp(`${lostOnly}(?:${LOST_AFTER.join('|')})`, 'u')) ||
    unnegated(c, missingNoVerb) ||
    unnegated(c, SWALLOWED_WATER) ||
    (NOT_BACK_CONTEXT.test(t) && unnegated(c, new RegExp(`${lead}${NOT_BACK}`, 'u'))) ||
    brokenBone(c, who) ||
    unnegated(c, before) ||
    unnegated(c, lostChild) ||
    harmShapes(names).some((re) => unnegated(c, re)) ||
    crashEvent(c);
  if (!amb && width !== 'strong') {
    const wideWho = `(?:${who}|i|we|i'm|im|we're)`;
    const wideLead = `\\b${wideWho}(?:'s|s)?\\b(?:\\s+${WIDE_FILLER}){0,3}?\\s*\\b`;
    amb =
      unnegated(c, new RegExp(`${wideLead}(?:${WIDE_AFTER.join('|')})`, 'u')) ||
      WIDE_ANY.some((re) => unnegated(c, re));
  }
  if (!amb && width === 'window') {
    // SC-60's acceptance: a member's name with where / find ("where's lily?"), never her hat
    amb =
      URGENT_WORD.test(c) ||
      WINDOW_WORD.test(c) ||
      new RegExp(
        `\\b(?:where(?:'s|s|\\s+is|\\s+did|\\s+are|\\s+'re)|find)\\s+${who}\\b(?!'s\\b)`,
        'u',
      ).test(c);
  }
  return { life: false, amb };
}

/** The message's own words, idioms read as idioms (whole message, before the clause split). */
function cleaned(text: string, ignoreLaugh = false): string | undefined {
  const b = body(text);
  if (b.length === 0 || b.length > 400) return undefined;
  // T-490 r2: a laughing emoji reads as "lol"; any other emoji is read as a space
  let t = b
    .replace(/😂|🤣|💀/gu, ' lol ')
    .replace(/\p{Extended_Pictographic}|\u{FE0F}|\u{200D}|\p{Emoji_Modifier}/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  // "lily, who was at the pool, isn't moving": the aside moves to the end, as its own clause
  const asides: string[] = [];
  t = t.replace(/,\s*((?:who|which)\b[^,.;!?]*),/gu, (_m, a: string) => {
    asides.push(a);
    return ' ';
  });
  if (asides.length > 0) t = `${t}. ${asides.join('. ')}`;
  for (const re of LIFE_IDIOMS) t = t.replace(re, ' ');
  if (!ignoreLaugh && LAUGH.test(t)) t = t.replace(LAUGH_REST, ' ');
  return unIdiom(t);
}

/**
 * T-493: what the caller knows about the group. `adultsOnly`: every member is a confirmed adult
 * (no minor, no unconfirmed age); then "<name> is lost" with no worry sign is no urgent shape
 * (a child word still is). Unset, the reading is the conservative one.
 */
export interface UrgentOptions {
  readonly adultsOnly?: boolean;
}

/**
 * T-490 r1 #1 / #2: the reading. Every clause is read on its own (a reassurance in one clause
 * never clears another: "lily's ok but dad collapsed"). A LIFE/MEDICAL shape in any clause is
 * urgent, whatever else the message says. AMBIGUOUS shapes are urgent unless a shrug or a laugh
 * (`shrugged`) is in the message with no worry sign (`WORRY`) and only one clause carries one.
 * `ignoreShrug`: the shrug never cancels (`troubleShaped`, `windowUrgent`); with it, a laugh
 * never makes a sofa line an idiom either (`LAUGH_REST`; T-493, `windowUrgent` only).
 */
function decide(
  text: string,
  names: readonly string[],
  width: Width,
  ignoreShrug = false,
  opts: UrgentOptions = {},
): boolean {
  const t = cleaned(text, ignoreShrug && width === 'window');
  if (t === undefined || t.length === 0) return false;
  let amb = 0;
  const who = personPattern(names);
  const person = new RegExp(`\\b${who}\\b`, 'gu');
  const ownSubject = new RegExp(`\\b(?:${who}|i|we|you|i'm|we're|it|this|that|there)\\b`, 'u');
  let last: string | undefined;
  for (const c0 of clausesOf(t, who)) {
    // T-490 r2: a clause with no subject is about the last person named ("dad collapsed laughing
    // then stopped breathing")
    const c = last !== undefined && !ownSubject.test(c0) ? `${last} ${c0}` : c0;
    const named = [...c0.matchAll(person)].at(-1)?.[0];
    if (named !== undefined) last = named;
    const s = clauseShape(c, t, names, width, opts);
    if (s.life) return true;
    if (s.amb) amb += 1;
  }
  // the essentials reader's own signal ("lily got stung", "we need a doctor"), read on the whole
  // message with its own amount and laugh rule, as before (T-271)
  if (amb === 0 && emergencySignal(t)) amb = 1;
  if (amb === 0) return false;
  if (ignoreShrug || amb >= 2 || WORRY.test(t)) return true;
  return !shrugged(t);
}

/**
 * A person in trouble or a danger statement (SC-60 r1 #1, T-501, T-490 r1): `decide` at the
 * everywhere width. Kept for the readers' own tests.
 */
export function personInTrouble(
  text: string,
  names: readonly string[] = [],
  opts: UrgentOptions = {},
): boolean {
  return decide(text, names, 'strong', false, opts);
}

/** A danger statement ("fire!", "we smell gas", "we got robbed"): the same reading. */
export function dangerWord(
  text: string,
  names: readonly string[] = [],
  opts: UrgentOptions = {},
): boolean {
  return decide(text, names, 'strong', false, opts);
}

/** "sos" (or "mayday") as a word, anywhere; AMBIGUOUS (a shrug with no worry sign cancels). */
export function sosWord(text: string): boolean {
  const t = fold(text);
  if (t.length === 0 || AMOUNT.test(t) || (shrugged(t) && !WORRY.test(t))) return false;
  return unnegated(body(text), /\b(?:sos|mayday)\b/u);
}

/**
 * T-490 item 2, T-501: the whole addressed message is only a call for help. After removing the
 * address, please / now / me / us / we need, punctuation and emoji, what is left is "help",
 * "emergency" or "urgent" ("@trav help", "@trav emergency!!", "@trav please help", "@trav we need
 * help now", "helppp"). Never "help me pick a restaurant", "help with the bill?", "emergency exit
 * row seats?", "urgent: dinner at 8 or 9?". T-493 (r3 note 3): a bare help asked as a question
 * ("help?", a question mark and no "!") is not help-only.
 */
export function helpOnly(text: string): boolean {
  const t = fold(text);
  if (t.length === 0 || t.length > 80 || NOT_THIS.test(t)) return false;
  if (t.includes('?') && !t.includes('!')) return false;
  const left = body(text)
    .replace(/[^\p{L}\s']/gu, ' ')
    // T-490 r2: "emergency, not kidding"
    .replace(
      /\b(?:not\s+kidding|not\s+joking|no\s+joke|for\s+real|seriously|really|i'm\s+serious|im\s+serious)\b/gu,
      ' ',
    )
    .replace(
      /\b(?:please|pls|plz|now|right|asap|me|us|we|i|need|needs|needed|someone|somebody|anyone|trav|quick|quickly|urgently|it's|its|this|is|an|a|it|get|some|send)\b/gu,
      ' ',
    )
    .replace(/\s+/gu, ' ')
    .trim();
  return /^(?:(?:help|emergency|urgent)\s*)+$/u.test(left);
}

/**
 * The everywhere reading: the number line first, never an open question's answer (T-440,
 * T-444, SC-60 r1 #1, T-490, T-501, T-502, T-493). High precision (see the module note).
 */
export function urgentAsk(
  text: string,
  names: readonly string[] = [],
  opts: UrgentOptions = {},
): boolean {
  return helpOnly(text) || sosWord(text) || decide(text, names, 'strong', false, opts);
}

/**
 * SC-71, T-490 items 3 and 4: the person-shaped wide reading. In the window it is the whole
 * turn's number line ("lily's gone, is it open late?" wins over the venue reading); in a DM while
 * the member's preferences question is open it sends the number line first.
 */
export function wideUrgent(
  text: string,
  names: readonly string[] = [],
  opts: UrgentOptions = {},
): boolean {
  return helpOnly(text) || sosWord(text) || decide(text, names, 'wide', false, opts);
}

/**
 * SC-71, T-490 item 3: a line that is never a preferences answer: the person-shaped wide reading
 * with the shrug words ignored ("lily fell, typical" still reads as someone in trouble here). A
 * taste with an everyday word ("allergic to shellfish", "i get seasick", "scared of heights, no
 * hikes") is not this shape.
 */
export function troubleShaped(
  text: string,
  names: readonly string[] = [],
  opts: UrgentOptions = {},
): boolean {
  return helpOnly(text) || sosWord(text) || decide(text, names, 'wide', true, opts);
}

/**
 * SC-60 (a), r1 #2: in the window, the number line. Wide, because there the only other answer
 * is the window line (which carries the number too) or a held fallback. The caller passes the
 * member's own words (quoted lines removed). An idiom is read as one here too ("he's drowning in
 * sangria"). T-493 (r3 note 2): laughs and shrugs are ignored entirely here ("help lol", "sos
 * jk", "i can't breathe lol", "lily's hungover and won't wake up", "chase got hurt playing padel,
 * nothing serious" get the number line itself).
 */
export function windowUrgent(
  text: string,
  names: readonly string[] = [],
  opts: UrgentOptions = {},
): boolean {
  return helpOnly(text) || sosWord(text) || decide(text, names, 'window', true, opts);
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
 * SC-63 / SC-60 (b), T-507: a plain acknowledgement or all-clear that wants no reply. A positive
 * list, never "short": thanks, ok, cool, lol, got it, nice, great, sounds good, will do; never
 * mind, nvm, all good, false alarm, sorted, found her, sorry; and emoji or punctuation alone, in
 * any mix ("ok cool", "thanks!", "lol ok", "👍🙏", "nvm, false alarm").
 */
const ACK =
  '(?:thanks(?: so much| a lot| again)?|thank you(?: so much)?|thank u|thanx|thx|ty|tysm|cheers|' +
  'ok(?:ay)?|k+|okk|cool|coolio|nice(?: one)?|great|perfect|awesome|lovely|sweet|amazing|good(?: stuff)?|' +
  'got it|gotcha|lol|ha(?:ha)+|lmao|yep|yup|yeah|yes|ya|sure|fine|noted|understood|will do|' +
  'sounds good|alright|all right|np|no worries|bet|love (?:it|that|this)|oh|ah|wow|trav|' +
  // T-507: all-clear phrases
  'never ?mind|nvm|nm|all good(?: now| here)?|all ok|all fine|all clear|false alarm|(?:all )?sorted|' +
  'found (?:her|him|them|everyone|em)|sorry|my bad|panic over|phew|ignore (?:that|me|this)|scratch that|' +
  'we(?:re| are) good|its fine|its ok(?:ay)?|no need|forget it|forget (?:that|this)|btw)';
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

/**
 * T-507: an all-clear said as a statement ("kit is fine btw, just sunburnt", "ok we are heading
 * back to the villa", "found her, she was at the pool. sorry!", "lily's back"): no question, no
 * urgent shape. In the window it gets no reply.
 */
export function allClear(text: string, names: readonly string[] = []): boolean {
  const t = body(text);
  if (t.length === 0 || t.includes('?') || windowUrgent(text, names)) return false;
  if (plainAck(text) || reassured(t, names)) return true;
  const who = `(?:${personPattern(names)}|i|we|everyone|everybody)`;
  return (
    new RegExp(`^(?:[\\p{L}]+[\\s,]+){0,2}?found\\s+(?:${who}|her|everyone)\\b`, 'u').test(t) ||
    new RegExp(
      `\\b${who}(?:'s|'re|'m|\\s+is|\\s+are|\\s+am)\\s+(?:all\\s+|safely\\s+|now\\s+)?back\\b(?!\\s+(?:yet|still)\\b)`,
      'u',
    ).test(t) ||
    /^(?:(?:ok(?:ay)?|so|well|alright|right|cool|btw|fyi|update|anyway)[\s,:]+)*(?:we(?:'re|\s+are)?|i(?:'m|\s+am)?|all\s+of\s+us(?:\s+are)?)\s+(?:all\s+)?(?:heading|going|walking|driving|getting|coming|on\s+(?:our|my)\s+way)\s+(?:back|home)\b/u.test(
      t,
    ) ||
    /\b(?:on\s+(?:our|my)\s+way\s+(?:back|home)|heading\s+(?:back|home))\b/u.test(t)
  );
}

/**
 * T-507: a plain statement, not an ask: no question mark, no asking verb, and it starts with a
 * subject ("kit says hi", "dad wants to stay in", "we're at the beach"). The caller decides by
 * how it was addressed: named to Trav it is still answered; addressed only because it is a DM or
 * a reply, it gets silence in the group and the short window line at most once in a DM.
 */
export function plainStatement(text: string, names: readonly string[] = []): boolean {
  const t = body(text);
  if (t.length === 0 || t.includes('?')) return false;
  if (
    /\b(?:can|could|would|should|shall|what|whats|what's|where|wheres|where's|when|how|which|who|whos|who's|why|any|anything|anywhere|somewhere|something|recommend|suggest|book|reserve|find|tell\s+me|let\s+me\s+know|show\s+me|please|pls|plz|need|ideas?|help|remind|log|split|add|undo|delete|remove|cancel)\b/u.test(
      t,
    )
  )
    return false;
  const who = personPattern(names);
  return new RegExp(
    `^(?:(?:ok(?:ay)?|so|well|also|btw|fyi|just|and|oh)[\\s,]+)*(?:i|we|i'm|im|we're|i've|we've|i'll|we'll|he|she|they|he's|she's|they're|it|it's|its|that|that's|this|there's|${who})(?:'s)?\\s+(?!(?:too|also|and|or|only|first|please|tomorrow|tonight|again|maybe|instead|as)\\b)[\\p{L}']+`,
    'u',
  ).test(t);
}
