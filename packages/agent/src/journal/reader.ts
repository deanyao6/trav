/**
 * T-234 (D-064): the deterministic journal reader. One group-thread line in,
 * zero or more journal facts out: a visit ("just left the tile museum",
 * "dinner at Ramiro tonight was unreal"), a plan ("we're doing Sintra
 * tomorrow") or a plan called off ("sintra's off"). It is the whole reader in
 * `TRAV_OFFLINE=1` and the first pass in live mode (the fast model reads what
 * it misses, `extract.ts`).
 *
 * Conservative on purpose: a question, a maybe ("we could do Sintra"), a
 * negation ("never been to X") or a name with no distinctive word ("the
 * hotel", "dinner") is no fact. The place must be words the member wrote.
 */
import type { IsoDate, IsoDateTime, JournalKind, TimeOfDay, TimeZone } from '@trav/core';
import { journal } from '@trav/core';

export interface JournalFact {
  readonly place: string;
  readonly kind: JournalKind;
  readonly status: 'done' | 'planned' | 'off';
  readonly localDate: IsoDate;
  readonly timeOfDay: TimeOfDay | null;
  /** The member's own few words about it ("unreal", "too touristy"). */
  readonly note?: string;
  /** Names written after "with" ("with dad"); matched to members by the caller. */
  readonly withNames?: readonly string[];
}

export interface ReadContext {
  /** When the line was sent. */
  readonly at: IsoDateTime;
  readonly timeZone: TimeZone;
  readonly tripStart?: IsoDate;
}

const MAX_PLACE_WORDS = 5;
const MAX_NOTE_CHARS = 40;

/** Where a place name stops. */
const STOP = String.raw`(?=\s+(?:tomorrow|tonight|today|yesterday|last night|last (?:year|week|month|summer|winter|spring|autumn|fall|time|trip)|next|this (?:morning|afternoon|evening|year|week|month)|finally|ago|once|later|earlier|now|with|and|then|but|because|cause|bc|so|was|were|is|it's|its|are|on (?:mon|tue|wed|thu|fri|sat|sun)\w*|on (?:the|our|my) way|at \d|around \d|by \d|for|to|towards|via|after|before|again|anymore|any more|lol|haha)\b|\s*[.,!?;:\n()]|\s+-\s|\s*$)`;
// Round 4: a place name never starts with "for", "to", "from"... ("left for Sintra").
const PLACE = String.raw`(?:the\s+)?(?!(?:for|to|towards|from|into|onto)\b)([\p{L}\p{N}'’&][\p{L}\p{N}'’&\- ]*?)`;

const MEAL = String.raw`(breakfast|brunch|lunch|dinner|supper|coffee|coffees|drinks|cocktails|a drink|a beer|beers|pastries|pasteis|pastéis|pastel de nata|pasteis de nata|ice cream|gelato|tapas|wine)`;

const QUESTION =
  /\?|^\s*(?:should|could|can|shall|where|what|which|who|how|any|anyone)\b|^\s*(?:do|does|did|have|has|is|are|were|was)\s+(?:we|you|u|they|y'?all|anyone|it|he|she|i)\b/i;
const HEDGE =
  /\b(?:if|maybe|perhaps|might|could|should|would|want|wants|wanted|want to|wanna|hope|hoping|supposed to|meant to|thinking (?:about|of)|how about|what about|not sure|probably not|anyone|someone|wish|idea|must|worth|consider(?:ing)?)\b/i;

/**
 * Anything that makes a line not a plain "we did / we will": a negation, a
 * report of someone else's words, a place that was shut, or a time outside
 * the trip. A visit or plan in such a line is never recorded by the rules
 * (live, the fast model reads it with the same rules; offline, nothing).
 */
const NEGATION =
  /\b(?:no|not|nah|nope|never|no way|don'?t|didn'?t|doesn'?t|won'?t|wouldn'?t|can'?t|cannot|couldn'?t|isn'?t|wasn'?t|aren'?t|weren'?t|haven'?t|hasn'?t|without|instead of|rather than)\b|n['’]t\b/i;
const REPORTED =
  /\b(?:said|says|saying|told|tells|telling|recommend\w*|suggest\w*|heard|hears|according|reckons?|insists?|swears?|apparently|supposedly|reviews?|rated|tripadvisor|google|article|blog|guidebook)\b/i;
/**
 * The place was shut or full. "full" alone is not: "we went to Belém, so full
 * now lol" is about them (round 3); only "was/is/were full", "full up" and
 * "fully booked" are the place.
 */
const CLOSED =
  /\b(?:closed|shut|(?:was|is|were|are|it'?s|totally|completely) full|full up|fully booked|booked (?:up|out)|sold out|no tables?|couldn'?t get (?:in|a table)|could not get (?:in|a table)|turned away|no (?:room|space|seats?)|too (?:long|busy|crowded))\b/i;
/**
 * They didn't get in, gave up, or are joking (round 3): "was packed so we
 * left", "the queue was mental", "a bust", "jk". The rules record nothing;
 * live, the fast model reads the line with these as counter-examples.
 */
const DID_NOT_GET_IN =
  /\b(?:packed|rammed|heaving|mobbed|in line|in the (?:queue|line)|queuing|queueing|gave up|give up|giving up|bail(?:ed)?|bust|instead|went elsewhere|went somewhere else|jk|j\/k|kidding|joking|lost our (?:booking|reservation|table)|no luck)\b|\b(?:so|and) (?:we|i) left\b|\bleft (?:early|right away|straight away|immediately)\b|\b(?:tried|wanted)\b[^.!?;]*\b(?:queue|line|wait)/i;
/**
 * Round 4: a queue or a wait is doubt only when nothing says it ended well
 * ("waited 10 min then got a table", "worth the wait"): see `GOT_IN`.
 */
const SOFT_DOUBT =
  /\b(?:queue[sd]?|line (?:was|is|round|around|out)|lines? (?:were|are)|wait(?:ed|ing)?)\b/i;
/**
 * Phrases that say they did get in, or are about something else. They are
 * taken out of the line before the doubt checks (so "no queue", "cant wait to
 * go back" and "worth it" are not read as a negation or a hedge), and they
 * cancel a soft doubt.
 */
const GOT_IN =
  /\b(?:(?:then |finally |eventually )?got (?:a table|in|seated|our table)|worth (?:it|the wait)|no (?:queue|line|wait)(?: at all)?|can'?t wait to go back|cannot wait to go back|then (?:we|i) left|waiting (?:for|on) (?:dad|mum|mom|my (?:dad|mum|mom|wife|husband|brother|sister|son|daughter)|the (?:others|rest|kids|boys|girls)|everyone|him|her|them|you|us)\b(?: (?:at|outside|by|near|in) the \w+)?)/gi;
/**
 * Seen from somewhere, or on a screen: not a visit (round 4: "saw Sintra from
 * the plane", "loved Ramiro on Netflix", "I loved Fado on the radio").
 */
const MEDIATED =
  /\b(?:from|on|in|through) (?:the |a |our |my )?(?:plane|flight|train|bus|boat|ferry|car|taxi|uber|window|balcony|tv|telly|netflix|youtube|radio|instagram|insta|tiktok|internet|phone|screen|film|movie|documentary|show|podcast|map|photos?|pictures?|video)\b/i;
/** A joke: never a fact, whoever reads it. */
const JOKE = /\b(?:jk|j\/k|kidding|joking)\b/i;
const OUT_OF_TRIP =
  /\b(?:last (?:year|month|summer|winter|spring|autumn|fall|time|trip|week)|years? ago|months? ago|weeks? ago|back in|in (?:19|20)\d\d|once|when i was|as a kid|before the trip)\b/i;

/**
 * The line with its questions taken out: a "?" voids only the clause it
 * ends ("we went to Ramiro? no" → "no"; "loved Belém. what's next?" →
 * "loved Belém."), as does a clause opening with a question word.
 */
export function withoutQuestions(text: string): string {
  const parts = text.match(/[^.!?\n]+[.!?\n]*|[.!?\n]+/g) ?? [];
  return parts
    .filter((p) => !p.includes('?') && !QUESTION.test(p.trim()))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A line that can never be a visit or plan, whoever reads it (rules or the fast model). */
export function neverAVisit(text: string): boolean {
  return (
    withoutQuestions(text).length === 0 ||
    CLOSED.test(text) ||
    OUT_OF_TRIP.test(text) ||
    JOKE.test(text)
  );
}

/**
 * What may stand before a visit or plan in its clause: nothing, fillers, and a
 * first-person subject ("we", "i", "dad and i"). "Sarah went", "my friend
 * had", "the guy at the hotel said" are someone else's, never the group's.
 */
const FIRST_PERSON_PREFIX =
  /^(?:(?:ok|okay|so|and|then|well|yeah|yep|yes|lol|omg|honestly|actually|also|ugh|wow|guys|update|alright|right)[,!:]?\s+)*(?:(?:we|i|we all|we both|both of us|all of us|the (?:two|three|four|five|six) of us|me and [\p{L}'’]+|[\p{L}'’]+ and (?:i|me))\s+)?(?:(?:just|finally|also|already|totally|really|then|first|now|all|both)\s+)*$/iu;

/**
 * A clause that opens with someone else: a determiner or third-person pronoun,
 * or a capitalized name that is not "I"/"We", a filler or a past-tense verb.
 */
const THIRD_PARTY_START =
  /^(?:(?:my|his|her|their|the|a|an|your|he|she|they|someone|somebody|people|everyone)\b|(?!(?:I|We|Ok|Okay|So|And|Then|Well|Yeah|Also|Just|Finally|Me)\b)[A-Z][\p{L}'’]*(?<!ed)\b)/u;

function clauseBefore(line: string, start: number): string {
  const before = line.slice(0, start);
  const cut = Math.max(
    before.lastIndexOf('. '),
    before.lastIndexOf('! '),
    before.lastIndexOf('; '),
    before.lastIndexOf(', '),
    before.lastIndexOf('\n'),
  );
  let clause = (cut >= 0 ? before.slice(cut + 2) : before).trim();
  // "waited 10 min then got a table at X": "then" starts a new clause (round 4).
  const then = ` ${clause} `.toLowerCase().lastIndexOf(' then ');
  // Only when the part before "then" is the group's own ("Sarah waited then
  // got a table" stays Sarah's).
  if (then >= 0 && !THIRD_PARTY_START.test(clause)) clause = clause.slice(then + 4).trim();
  // Trailing space so FIRST_PERSON_PREFIX sees whole words ("we " before the verb).
  return clause.length === 0 ? '' : `${clause} `;
}

/** Time words a place name never contains ("Belcanto last year", "Portugal finally"). */
const TIME_IN_NAME =
  /\b(?:last|next|this|tomorrow|tonight|today|yesterday|finally|ago|week|month|year|morning|evening|afternoon)\b/i;

const FUTURE =
  /\b(?:tomorrow|tonight|later|this (?:afternoon|evening)|on (?:mon|tue|wed|thu|fri|sat|sun)\w*|gonna|going to|we'?ll|we will|let'?s|lets|plan(?:ning)?|booked|reserved|reservation|heading|we'?re (?:doing|going|having|eating|hitting|seeing|visiting|trying)|at \d)\b/i;
const PAST =
  /\b(?:was|were|had|ate|loved|liked|hated|just|went|been|last night|yesterday|earlier|got back|left)\b/i;

const MEAL_TOD: Readonly<Record<string, TimeOfDay>> = {
  breakfast: 'morning',
  brunch: 'morning',
  lunch: 'midday',
  dinner: 'evening',
  supper: 'evening',
  drinks: 'evening',
  cocktails: 'evening',
  'a drink': 'evening',
  'a beer': 'evening',
  beers: 'evening',
  wine: 'evening',
};

function mealKind(meal: string): JournalKind {
  const m = meal.toLowerCase();
  if (/coffee|pastr|pastel|pasteis|pastéis|ice cream|gelato/.test(m)) return 'cafe';
  if (/drink|cocktail|beer|wine/.test(m)) return 'bar';
  return 'meal';
}

/** Words a place name never is, said alone. */
const NOT_A_PLACE =
  /^(?:it|that|this|there|here|home|bed|sleep|out|in|back|up|down|them|him|her|you|me|us|everyone|everything|something|nothing|anything|some|a|an|one|lots|food|stuff|a walk|a nap|nap|shower|the plan|plans|laundry|work|groceries|shopping)$/i;

function cleanName(raw: string): string | undefined {
  const name = journal.cleanPlace(raw.replace(/^(?:the|some)\s+/i, ''));
  if (name === undefined) return undefined;
  if (NOT_A_PLACE.test(name) || TIME_IN_NAME.test(name)) return undefined;
  const words = name.split(/\s+/);
  if (words.length > MAX_PLACE_WORDS) return undefined;
  if (!journal.isDistinctive(name)) return undefined;
  return name;
}

/** "was unreal", "too touristy": the member's own few words after the place. */
function noteAfter(rest: string): string | undefined {
  const m =
    /^\s*(?:,\s*)?(?:(?:tonight|today|last night|yesterday|this morning)\s+)?(?:was|were|is|'s)\s+((?:so |really |pretty |very |too |kinda |a bit |super |actually |honestly )?[\p{L}' -]{2,40}?)(?=\s*(?:[.,!?;]|$|\s+(?:but|and|tho|though|lol|haha)\b))/iu.exec(
      rest,
    ) ??
    /^\s*[,-]\s*((?:too |so |really |very |kinda |a bit )[\p{L}' -]{2,30}?)(?=\s*(?:[.,!?;]|$))/iu.exec(
      rest,
    );
  if (m === null) return undefined;
  const note = m[1]!.trim().replace(/\s+/g, ' ');
  if (note.length === 0 || note.length > MAX_NOTE_CHARS) return undefined;
  if (/^(?:the|a|an|at|in|on|closed|open|booked|full)$/i.test(note)) return undefined;
  return note;
}

function withNames(text: string): string[] {
  const m =
    /\bwith\s+([\p{L}' ]+?)(?=[.,!?;]|$|\s+(?:tonight|today|yesterday|last night|tomorrow|was|were)\b)/iu.exec(
      text,
    );
  if (m === null) return [];
  return m[1]!
    .split(/\s*(?:,|\band\b|&)\s*/i)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s.length <= 30);
}

interface Pattern {
  readonly re: RegExp;
  readonly status: 'done' | 'planned' | 'off' | 'by_tense';
  /** Index of the place group. */
  readonly place: number;
  /** Index of a meal-word group, when there is one. */
  readonly meal?: number;
  readonly kind?: JournalKind;
}

const re = (s: string): RegExp => new RegExp(s, 'iu');

const PATTERNS: readonly Pattern[] = [
  // called off
  {
    re: re(
      String.raw`\b(?:not|no longer|aren'?t|won'?t)\s+(?:doing|going to|going|visiting|hitting|seeing)\s+${PLACE}${STOP}`,
    ),
    status: 'off',
    place: 1,
  },
  {
    re: re(
      String.raw`\b(?:skip|skipping|cancel|cancelling|canceling|scrap|scrapping|ditch|ditching|drop|dropping)\s+${PLACE}${STOP}`,
    ),
    status: 'off',
    place: 1,
  },
  {
    re: re(
      String.raw`^(?:(?:ok|okay|so|actually|nvm|update|change of plans?)[,:]?\s+)*${PLACE}\s*(?:is|'s|’s)\s+(?:off|cancelled|canceled|not happening)\b`,
    ),
    status: 'off',
    place: 1,
  },
  {
    re: re(String.raw`\bno\s+${PLACE}\s+(?:tomorrow|today|tonight|after all)\b`),
    status: 'off',
    place: 1,
  },
  // round 3: "sintra was cancelled", "sintra got cancelled", "forget sintra"
  {
    re: re(
      String.raw`^(?:(?:ok|okay|so|actually|nvm|update|ugh|well|guys)[,:]?\s+)*${PLACE}\s+(?:was|got|has been|is being|been)\s+(?:cancelled|canceled|called off|scrapped|off)\b`,
    ),
    status: 'off',
    place: 1,
  },
  {
    re: re(
      String.raw`^(?:(?:ok|okay|so|actually|nvm|well|guys)[,:]?\s+)*(?:let'?s\s+|just\s+)?forget(?:\s+about)?\s+${PLACE}${STOP}`,
    ),
    status: 'off',
    place: 1,
  },
  // a meal or drinks at a place
  {
    re: re(
      String.raw`\b(?:had|ate|grabbed|got|having|grabbing|getting)\s+(?:some\s+|a\s+)?${MEAL}\s+(?:at|@|in)\s+${PLACE}${STOP}`,
    ),
    status: 'by_tense',
    place: 2,
    meal: 1,
  },
  {
    re: re(String.raw`\b${MEAL}\s+(?:at|@)\s+${PLACE}${STOP}`),
    status: 'by_tense',
    place: 2,
    meal: 1,
  },
  // plans
  {
    re: re(
      String.raw`\b(?:we'?re|we are|we'?ll|we will|let'?s|lets|gonna|going to|we'?re going to|plan is to|planning to|planning on|booked)\s+(?:go\s+)?(?:do|doing|go to|going to|head to|heading to|hit|hitting|visit|visiting|check out|checking out|see|seeing|try|trying|eat at|eating at)\s+${PLACE}${STOP}`,
    ),
    status: 'planned',
    place: 1,
  },
  {
    // Round 4: "left for X", "leaving for X", "left to X" are where they are
    // going: at most a plan for today, never a visit.
    re: re(
      String.raw`\b(?:heading to|headed to|heading for|headed for|off to|on our way to|on the way to|(?:just\s+)?(?:left|leaving|set off|setting off) (?:for|to))\s+${PLACE}${STOP}`,
    ),
    status: 'planned',
    place: 1,
  },
  // visits
  {
    re: re(String.raw`\b(?:just\s+)?(?:left|leaving)\s+${PLACE}${STOP}`),
    status: 'done',
    place: 1,
  },
  {
    re: re(
      String.raw`\b(?:went (?:up |down |over |out |back )?to|been to|visited|ate at|dined at|got a table at|got in at|got into|got back from|back from|came back from|ended up at|stopped at|stopped by|walked around|walked through|(?:walked|climbed|hiked) (?:up |over |down )?to|walked up|toured|explored)\s+${PLACE}${STOP}`,
    ),
    status: 'done',
    place: 1,
    kind: 'sight',
  },
  // "we did X", "me and dad did X", "loved X": the subject is checked by
  // FIRST_PERSON_PREFIX. "tried X" is never a visit on its own (round 3:
  // "we tried Ramiro, queue round the block").
  {
    re: re(String.raw`\b(?:did|saw|loved|liked|checked out)\s+${PLACE}${STOP}`),
    status: 'done',
    place: 1,
  },
  {
    re: re(String.raw`\b(?:we'?re|we are|i'?m|currently)\s+(?:at|in)\s+${PLACE}${STOP}`),
    status: 'done',
    place: 1,
  },
];

const VERB_NOTE = /\b(loved|liked|hated)\b/i;

/**
 * Facts in one line. `ctx.at` anchors "tonight", "tomorrow", "last night" and
 * a weekday; with no day word a visit is the line's own trip day (01:00 ⇒ the
 * evening before) and a plan is today.
 */
export function readJournalLine(text: string, ctx: ReadContext): JournalFact[] {
  const whole = text
    .replace(/^\s*@trav\b[\s,:]*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (whole.length === 0 || whole.length > 400) return [];
  // A "?" voids only its own clause (round 3).
  const line = withoutQuestions(whole);
  if (line.length === 0) return [];
  // A wrong memory is worse than a missing one: any doubt and no visit or plan
  // is read (live, the fast model reads such a line; offline, nothing).
  // Round 4: "got a table", "worth the wait", "no queue" say they got in.
  const gotIn = new RegExp(GOT_IN.source, 'i').test(whole);
  const scrubbed = whole.replace(GOT_IN, ' ');
  const doubtful =
    HEDGE.test(scrubbed) ||
    NEGATION.test(scrubbed) ||
    REPORTED.test(scrubbed) ||
    CLOSED.test(scrubbed) ||
    DID_NOT_GET_IN.test(scrubbed) ||
    (SOFT_DOUBT.test(scrubbed) && !gotIn) ||
    MEDIATED.test(scrubbed) ||
    OUT_OF_TRIP.test(scrubbed);
  const out: JournalFact[] = [];
  const taken: [number, number][] = [];
  for (const p of PATTERNS) {
    const m = p.re.exec(line);
    if (m === null) continue;
    const start = m.index;
    const end = start + m[0].length;
    if (taken.some(([s, e]) => start < e && end > s)) continue;
    // "the fado show at Clube de Fado": the place is what follows the last "at".
    const name = cleanName((m[p.place] ?? '').replace(/^.*\s(?:at|@)\s+(?=\S)/iu, ''));
    if (name === undefined) continue;
    const meal = p.meal !== undefined ? m[p.meal]?.toLowerCase() : undefined;
    let status: 'done' | 'planned' | 'off';
    if (p.status === 'off') {
      // Calling a plan off only ever closes an open plan; it never records a visit.
      status = 'off';
    } else {
      if (doubtful) continue;
      // Only the group's own words: nothing but fillers and "we"/"i" before it.
      if (!FIRST_PERSON_PREFIX.test(clauseBefore(line, start))) continue;
      if (p.status === 'by_tense') {
        // "dinner at X" with no tense said is no fact either way.
        // "coffee at A Brasileira this morning", said after the morning: done.
        const morningGone =
          /\bthis morning\b/i.test(line) &&
          !['morning', 'late'].includes(journal.timeOfDayOf(ctx.at, ctx.timeZone));
        const tense =
          PAST.test(line) || morningGone ? 'done' : FUTURE.test(line) ? 'planned' : undefined;
        if (tense === undefined) continue;
        status = tense;
      } else {
        status = p.status;
      }
    }
    const dir = status === 'planned' ? 'future' : 'past';
    const day = journal.resolveDay(line, {
      now: ctx.at,
      timeZone: ctx.timeZone,
      ...(ctx.tripStart !== undefined ? { tripStart: ctx.tripStart } : {}),
      direction: dir,
    });
    // "we're doing Sintra tomorrow": a plan said with a past day is no plan.
    const today = journal.journalDayOf(ctx.at, ctx.timeZone);
    if (status === 'planned' && day !== undefined && day.date < today) continue;
    if (status === 'done' && day !== undefined && day.date > today) continue;
    let tod: TimeOfDay | null = meal !== undefined ? (MEAL_TOD[meal] ?? null) : null;
    if (tod === null) {
      if (/\b(?:last night|tonight)\b/i.test(line)) tod = 'evening';
      else if (/\bthis morning\b/i.test(line)) tod = 'morning';
      else if (/\bthis afternoon\b/i.test(line)) tod = 'afternoon';
      else if (status === 'done' && day === undefined)
        tod = journal.timeOfDayOf(ctx.at, ctx.timeZone);
    }
    let kind: JournalKind;
    if (meal !== undefined) {
      const mk = mealKind(meal);
      kind = mk === 'meal' && journal.kindFromName(name) === 'cafe' ? 'cafe' : mk;
    } else {
      const verbKind: JournalKind = /\b(?:do|doing|did)\b/i.test(m[0]) ? 'activity' : 'other';
      kind = journal.kindFromName(name, p.kind ?? verbKind);
    }
    const rest = line.slice(end);
    const verb = VERB_NOTE.exec(m[0]);
    const note = noteAfter(rest) ?? (verb !== null ? `${verb[1]!.toLowerCase()} it` : undefined);
    const names = withNames(line);
    out.push({
      place: name,
      kind,
      status,
      localDate: day?.date ?? today,
      timeOfDay: tod,
      ...(note !== undefined && status !== 'off' ? { note } : {}),
      ...(names.length > 0 ? { withNames: names } : {}),
    });
    taken.push([start, end]);
  }
  // One fact per place: the first pattern that named it wins.
  return out.filter((f, i) => out.findIndex((g) => journal.samePlace(g.place, f.place)) === i);
}

/** A cheap pre-filter for the live batch: could this line mention a place or a plan? */
export function mightMentionPlace(text: string): boolean {
  if (text.length < 6 || text.length > 600) return false;
  return (
    /\b(?:at|to|from|left|visited|did|doing|saw|tried|loved|dinner|lunch|breakfast|brunch|coffee|drinks|tomorrow|tonight|yesterday|last night|off|skip|cancel|museum|market|castle|tower|beach|tour|restaurant|bar|cafe|café)\b/i.test(
      text,
    ) || /\s[A-Z][\p{L}]{2,}/u.test(text)
  );
}
