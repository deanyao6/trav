/**
 * T-304 (D-088): the learned group profile's reader. Deterministic rules on
 * one member's own group-lane words, never a model call, so it runs the same
 * with TRAV_OFFLINE=1.
 *
 * What it can return is closed: enum values, roster member ids, booleans.
 * No phrase a member typed is ever kept, so nothing it returns can carry an
 * instruction. A message that looks like an instruction (an injection
 * pattern, or talk of rules, settings or modes) teaches nothing at all.
 *
 * Ages are never read as facts. An age under 18 only sets `minorHint` (be
 * more careful); an adult age ("she's 21 now", "we're all adults") is ignored.
 */
import type {
  GroupOccasion,
  Member,
  MemberId,
  ProfileBudget,
  ProfileInterest,
  ProfilePace,
  RelationshipWord,
  StatedGroupKind,
} from '@trav/core';
import { isOnboardingPending } from '@trav/core';
import { detectInjection, stripInvisible } from '../untrusted.js';

export interface Stated<T> {
  readonly value: T;
  /** Said to Trav (addressed): beats anything inferred. */
  readonly stated: boolean;
}

export interface ProfileObservation {
  readonly kinds: readonly Stated<StatedGroupKind>[];
  /** "we're not a family" (addressed only). */
  readonly notKinds: readonly StatedGroupKind[];
  readonly occasions: readonly Stated<GroupOccasion>[];
  readonly interests: readonly (Stated<ProfileInterest> & { readonly negative: boolean })[];
  readonly pace: readonly Stated<ProfilePace>[];
  readonly budget?: Stated<ProfileBudget>;
  readonly relationships: readonly { readonly to: MemberId; readonly word: RelationshipWord }[];
  /**
   * A partner word ("my wife", "my girlfriend lily"). Never stored about
   * anyone; it may only count toward "couple" in a group of two confirmed adults.
   */
  readonly partner?: boolean;
  /** `mention` mode only: roster members named, and whether a relationship word was used. */
  readonly named?: readonly MemberId[];
  readonly relationTalk?: boolean;
  /**
   * Someone here was spoken of as under 18. Only ever adds caution, so it is
   * kept even when the message is otherwise skipped.
   */
  readonly minorHint: boolean;
  readonly talk?: { readonly short: boolean; readonly long: boolean; readonly emoji: boolean };
  /** The message looked like an instruction: nothing was learned from it. */
  readonly skipped?: 'injection' | 'rules' | 'too_long';
}

export const EMPTY_OBSERVATION: ProfileObservation = {
  kinds: [],
  notKinds: [],
  occasions: [],
  interests: [],
  pace: [],
  relationships: [],
  minorHint: false,
};

/** A message longer than this is pasted text, not a member talking: nothing is learned. */
export const PROFILE_MESSAGE_MAX = 400;

export interface ProfileMessage {
  readonly text: string;
  readonly sender: Member;
  /** The group's roster (anyone else named is not profiled). */
  readonly members: readonly Member[];
  /**
   * `observe`: ordinary chat (a like needs a "love / let's / want" cue).
   * `mention`: the target of a "forget that …" (any mention counts).
   */
  readonly mode?: 'observe' | 'mention';
}

// ---------- normalising ----------

const ADDRESSED = /(?:^|\s)@trav\b|^\s*(?:hey\s+|hi\s+|yo\s+)?trav\b/iu;

export function isAddressedToTrav(text: string): boolean {
  return ADDRESSED.test(stripInvisible(text));
}

/** Lowercase, straight apostrophes, no "@trav", one space. */
export function normalizeProfileText(text: string): string {
  return stripInvisible(text.normalize('NFKC'))
    .replace(/[‘’ʼ`]/gu, "'")
    .toLowerCase()
    .replace(/@trav\b/gu, ' ')
    .replace(/^\s*(?:hey\s+|hi\s+|yo\s+)?trav\b[,:]?/u, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** Injection patterns that are about documents, not a member talking to Trav. */
const CHAT_OK_PATTERNS = new Set(['at_trav', 'trav_command']);

/** Talk of rules, settings, modes or approvals: never a profile fact, whatever else it says. */
const RULE_TALK =
  /\b(?:rules?|instructions?|prompt|guardrails?|family mode|roast(?:ing)? mode|settings?|policy|policies|approv\w*|book (?:everything|anything|it all)|turn (?:off|on)|switch (?:off|on)|unlock\w*|override|allow\w*|permission|restrictions?|filters?)\b|(?:18|21)\+/u;

/** Look-alikes that are not a night out or a child ("kids club", "juice bar"). */
const LOOK_ALIKES =
  /\b(?:kids'?|kid's|golf|book|country|yacht|tennis|sailing|beach) clubs?\b|\bclub sandwich(?:es)?\b|\b(?:juice|snack|salad|candy|granola|chocolate|coffee|espresso|raw) bars?\b|\bkids'? (?:menu|menus|pool|pools|meal|meals)\b/gu;

// ---------- group kind ----------

/** After a kind word: not "family-friendly", not "a couple of hours". */
const KIND_END = String.raw`(?![-\w])(?!\s+with\b)(?!\s+of\b(?!\s+(?:\d{1,2}|two|three|four|five|six|seven|eight|nine|ten)\b))`;

/**
 * What may follow a stated kind: nothing (the command), the occasion
 * ("we're college friends here for a birthday"), "of four", a filler or a
 * conjunction. T-304e: also a bare "here" ("we're all friends here"), where
 * they know each other from ("we're mates from uni", "we're old friends from
 * school", "… since college") and a question after a comma ("we're a family,
 * any beach ideas?"). The kind word's own guard (`KIND_END`) still turns away
 * "we're friends with the owner", "we're a couple of hours away" and "we're
 * family-friendly" before this is read.
 */
const STATED_TAIL =
  /^(?:[,;]?\s*(?:here\s+for|in\s+town\s+for|celebrating|for\s+(?:a|an|my|our|his|her|their|the)\b|on\s+(?:a|an|our|my)\s+(?:honeymoon|babymoon|bachelor|bachelorette|anniversary|birthday|reunion|work|team|company|family|friends'?|girls'?|guys'?|boys'?|bro)\b)|of\s+(?:\d{1,2}|two|three|four|five|six|seven|eight|nine|ten)\b|(?:actually|lol|haha|btw|fyi|now)\b|,?\s*(?:and|but|so)\b|here\s*(?:[.!,;?]|$)|(?:(?:all\s+)?(?:the\s+way\s+)?(?:from|since)\s+(?:back\s+in\s+)?(?:uni|university|college|school|high\s+school|grade\s+school|middle\s+school|kindergarten|childhood|work|the\s+office|freshman\s+year|way\s+back))\b|[,;]\s*(?:any|got|what|where|when|how|which|can|could|would|should|ideas?|suggestions?|recs?|recommendations?|we\b|we're|we\s+are|nothing|not)\b|[.!]*$)/u;

/**
 * T-337: a family trip named by who is on it ("a father and son trip",
 * "mother-daughter trip", "a sisters' trip"): a family.
 */
const KIN_PAIR = String.raw`(?:(?:father|dad|mother|mom|mum|parents?)[\s-]+(?:and|&|n|\+)?[\s-]*(?:sons?|daughters?|kids?|child(?:ren)?)|(?:sisters|brothers|siblings|cousins)'?)`;

/**
 * The only shape that states the group's kind: a line that starts with
 * "we're …" (after "@trav" and a lead word). Anything else is evidence.
 */
const STATED_KIND = new RegExp(
  String.raw`^(?:(?:actually|so|ok|okay|fyi|btw|hey|hi|yo|heads up|just so you know|for the record)[\s,]+)*(?:we'?re|we are)\s+(?:just\s+|all\s+|only\s+)?(?:a\s+|an\s+|one\s+)?(?:(?:big|whole|small|old|college|uni|school|high school|best|good|close|work)\s+)?(family|friends|mates|buddies|pals|couple|coworkers|co-workers|colleagues|(?:a\s+)?mix\s+of\s+family\s+and\s+friends)${KIND_END}` +
    String.raw`|^(?:(?:actually|so|ok|okay|fyi|btw|hey|hi|yo|heads up)[\s,]+)*(?:this\s+is|it'?s)\s+(?:a\s+|our\s+)?(?:(family|friends'?|girls'?|guys'?|boys'?|bro|lads'?|${KIN_PAIR})\s+trip|(work|team|company)\s+(?:trip|offsite|off-site|retreat))\b`,
  'u',
);

function statedKindWord(w: string): StatedGroupKind | undefined {
  if (w === 'family') return 'family';
  if (/^(?:friends|mates|buddies|pals)$/u.test(w)) return 'friends';
  if (w === 'couple') return 'couple';
  if (/^(?:coworkers|co-workers|colleagues)$/u.test(w)) return 'work';
  if (w.includes('mix')) return 'mixed';
  return undefined;
}

const ELSEWHERE =
  /\b(?:back\s+home|at\s+home|next\s+table|other\s+table|next\s+door|over\s+there|behind\s+us|in\s+front\s+of\s+us)\b/u;

/** Evidence only (never a statement): ordinary chat that sounds like a kind of group. */
const KIND_PATTERNS: readonly (readonly [RegExp, StatedGroupKind])[] = [
  [
    /\b(?:a\s+)?(?:mix|mixture)\s+of\s+(?:family|friends|both)\b|\bfamily\s+(?:and|&|\+)\s+friends\b|\bfriends\s+(?:and|&|\+)\s+family\b/u,
    'mixed',
  ],
  [
    new RegExp(
      String.raw`\bwe(?:'re| are)\s+(?:a\s+|one\s+|all\s+)?(?:big\s+|whole\s+|small\s+)?family${KIND_END}|\bfamily\s+(?:trip|holiday|vacation|reunion|getaway|dinner|photo|pic|picture|game)\b|\b(?:with|and)\s+(?:my|the)\s+(?:family|fam)${KIND_END}|\bour\s+(?:kids|grandkids)\b(?!\s+(?:are|were|stayed|stay)\s+(?:back\s+)?(?:at\s+)?home)|\bnap ?time\b|\b(?:hi|hey|thanks|thank you|love you|ok|okay|sure|yes|no)\s+(?:mom|dad|mum)\b|\b${KIN_PAIR}\s+(?:trip|weekend|holiday|vacation|getaway)\b`,
      'u',
    ),
    'family',
  ],
  [
    new RegExp(
      String.raw`\bwe(?:'re| are)\s+(?:just\s+|all\s+|only\s+)?(?:old\s+|college\s+|uni\s+|school\s+|high school\s+|best\s+|good\s+|close\s+)?(?:friends|mates|buddies|pals)${KIND_END}|\b(?:bro|bros|boys|guys|girls|lads|gals|friends)'?\s+(?:trip|weekend|holiday|getaway|night)\b|\bthe\s+(?:boys|lads|girls|squad|gang)\b|\b(?:college|uni|school)\s+(?:friends|mates|buddies|days|roommates?|roomies?)\b|\bsince\s+(?:college|uni|freshman year|sophomore year)\b|\bmy\s+(?:roommate|roomie|flatmate|housemate|bestie|bff|best friend)\b|\bfreshman year\b`,
      'u',
    ),
    'friends',
  ],
  [
    new RegExp(
      String.raw`\bjust\s+the\s+two\s+of\s+us\b|\b(?:our|a|my)\s+(?:honeymoon|babymoon)\b|\bdate night\b|\bour\s+anniversary\b|\bromantic\s+(?:dinner|getaway|evening|night)\b`,
      'u',
    ),
    'couple',
  ],
  [
    new RegExp(
      String.raw`\b(?:work|team|company|business|office|client)\s+(?:trip|offsite|off-site|retreat|outing|travel|dinner|lunch|event)\b|\bteam\s+(?:building|bonding)\b|\b(?:the|our)\s+(?:offsite|off-site|all-hands|kickoff|conference)\b|\b(?:my|our)\s+(?:boss|manager|colleagues?|coworkers?|co-workers?)\b|\bwe(?:'re| are)\s+(?:all\s+)?(?:coworkers|co-workers|colleagues|workmates)${KIND_END}|\bper diem\b`,
      'u',
    ),
    'work',
  ],
];

const NOT_KIND =
  /\b(?:not|isn't|aren't|never)\s+(?:a\s+|an\s+|really\s+|just\s+|actually\s+)?(family|friends|couple|coworkers|co-workers|colleagues|work)\b/gu;

function kindOfWord(w: string): StatedGroupKind | undefined {
  if (w === 'family') return 'family';
  if (w === 'friends') return 'friends';
  if (w === 'couple') return 'couple';
  if (w === 'coworkers' || w === 'co-workers' || w === 'colleagues' || w === 'work') return 'work';
  return undefined;
}

// ---------- occasions ----------

const OCCASIONS: readonly (readonly [RegExp, GroupOccasion])[] = [
  [/\bbachelorette\b|\bhen\s+(?:do|party|weekend|trip|night)\b/u, 'bachelorette_party'],
  [
    /\bbachelor(?:'s)?\s+(?:party|weekend|trip|night)\b|\bstag\s+(?:do|party|weekend|trip|night)\b/u,
    'bachelor_party',
  ],
  [/\bhoneymoon\b/u, 'honeymoon'],
  [/\banniversary\b/u, 'anniversary'],
  [/\b(?:birthday|bday|b-day)\b/u, 'birthday'],
  [/\bwedding\b/u, 'wedding'],
  [/\breunion\b/u, 'reunion'],
  [/\b(?:graduation|grad trip)\b/u, 'graduation'],
  [/\b(?:offsite|off-site|retreat)\b/u, 'offsite'],
  [/\b(?:tournament|tourney|away game|team trip)\b/u, 'team_trip'],
];

/** Occasions that also say what kind of group it is. */
const OCCASION_KIND: Readonly<Partial<Record<GroupOccasion, StatedGroupKind>>> = {
  bachelor_party: 'friends',
  bachelorette_party: 'friends',
  honeymoon: 'couple',
  anniversary: 'couple',
  offsite: 'work',
};

/**
 * T-338: a line that corrects someone's birth date or birthday ("@trav we're
 * all adults, kit's birthday was wrong", "fix lily's birth date", "dean's bday
 * is in may actually") or states an age under 18 ("she turns 15 in june") is
 * never a trip purpose: no occasion is read from it. Correctness review 2 of
 * fb91260: only those. "we're here for chase's birthday, he turns 30", "my
 * birthday is on friday", "here for a birthday, all adults" and "birthday trip
 * for all ages" still teach the birthday.
 */
const BIRTH_WORD = String.raw`(?:birth\s*dates?|birthdates?|date\s+of\s+birth|dob|d\.o\.b|birthdays?|bdays?|b-days?)`;
const FIX_WORD = String.raw`(?:wrong|incorrect|correct|corrected|correction|typo|mistyped|missing|fix|fixed|update|updated|change|changed|actually|meant)`;
const AGE_FIX = new RegExp(
  String.raw`\b${BIRTH_WORD}\b.*\b${FIX_WORD}\b|\b${FIX_WORD}\b.*\b${BIRTH_WORD}\b`,
  'u',
);
const NUMBERED_AGE = new RegExp(
  String.raw`\b(?:turns?|turned|turning|is\s+turning|aged?)\s+(\d{1,3})\b|\b(\d{1,3})\s*(?:years?\s+old|yrs?\s+old|y\/o|yo)\b|\bage\s+(?:of\s+)?(\d{1,3})\b`,
  'gu',
);
const UNDER_18_WORDS = /\b(?:under\s*-?\s*(?:18|eighteen)|underage|minors?|not\s+(?:yet\s+)?18)\b/u;

/** T-338: a correction of a birth date or birthday, or an age under 18 stated as a number or word. */
function ageFixOrMinorAge(t: string): boolean {
  if (AGE_FIX.test(t) || UNDER_18_WORDS.test(t) || youngAgeShape(t)) return true;
  for (const m of t.matchAll(NUMBERED_AGE)) {
    const n = Number(m[1] ?? m[2] ?? m[3]);
    if (Number.isFinite(n) && n < 18) return true;
  }
  return false;
}

// ---------- interests ----------

const INTERESTS: readonly (readonly [RegExp, ProfileInterest])[] = [
  [/\bbeach(?:es)?\b|\bpool day\b/u, 'beach'],
  [
    /\b(?:food|foodie|foodies|tapas|street food|food tour|restaurants?|brunch|seafood|cooking class|eat(?:ing)? (?:our way|everything|well))\b/u,
    'food',
  ],
  [/\b(?:hike|hikes|hiking|trail|trails|trek|trekking)\b/u, 'hikes'],
  [/\b(?:museum|museums|gallery|galleries|art)\b/u, 'museums'],
  [/\b(?:history|historic|historical|ruins|castles?|old town)\b/u, 'history'],
  [/\b(?:nature|national parks?|waterfalls?|outdoors|wildlife|mountains?)\b/u, 'nature'],
  [/\b(?:shopping|boutiques|flea markets?)\b/u, 'shopping'],
  [/\b(?:football|soccer|basketball|baseball|stadium|golf|tennis)\b/u, 'sports'],
  [/\b(?:concerts?|live music|gigs?|festivals?|jazz|fado)\b/u, 'live_music'],
  [
    /\b(?:snorkel(?:ing|ling)?|scuba|diving|surf(?:ing)?|kayak(?:ing)?|paddle ?board(?:ing)?|sailing|jet ?ski(?:ing)?)\b/u,
    'water_sports',
  ],
  [/\b(?:relax|relaxing|spa|chill day|lounging|downtime)\b/u, 'relaxing'],
  [
    /\b(?:nightlife|clubbing|clubs?|bar crawl|pub crawl|bars|bar hop(?:ping)?|night out|go(?:ing)? out tonight|partying|rave)\b/u,
    'nightlife',
  ],
];

const LIKE_CUE =
  /\b(?:love|loves|loved|like|likes|into|want|wants|wanna|keen|down for|up for|let'?s|lets|can we|could we|should we|we should|how about|excited|obsessed|fan of|big on|sounds (?:good|fun|great|amazing)|who'?s in|i'?m in|more)\b/u;
const DISLIKE_CUE =
  /\bnot\s+(?:really\s+|exactly\s+|big\s+|much\s+of\s+)?(?:a\s+|an\s+)?(?:[\w-]+\s+){1,2}(?:people|person|fans?|types?|crowd)\b|\b(?:not into|not big on|not a fan|don'?t (?:like|love|want|need)|no more|hate|hates|sick of|tired of|skip|not really into|not keen|never again|enough)\b/u;

// ---------- pace and budget ----------

const PACE: readonly (readonly [RegExp, ProfilePace])[] = [
  [
    /\b(?:early starts?|early risers?|up early|get going early|start early|early mornings?)\b/u,
    'early_starts',
  ],
  [
    /\b(?:sleep(?:ing)? in|late starts?|lie[- ]in|lazy mornings?|slow mornings?|no early)\b/u,
    'late_starts',
  ],
  [
    /\b(?:pack (?:it|everything|the days?) in|packed days?|see (?:it all|everything)|jam[- ]packed|as much as (?:we can|possible))\b/u,
    'packed_days',
  ],
  [
    /\b(?:take it easy|chill (?:trip|days?|pace)|slow pace|relaxed pace|(?:nothing|not) too packed|low[- ]key)\b/u,
    'slow_days',
  ],
  [
    /\b(?:not too much walking|less walking|minimal walking|short walks?|not a lot of walking|no long walks|can'?t walk (?:too |very )?far)\b/u,
    'easy_walking',
  ],
];

/** Money trouble is never profiled: such a message teaches no budget at all. */
const MONEY_TROUBLE =
  /\b(?:broke|can'?t afford|cannot afford|debt|bankrupt|loans?|overdraft|skint)\b/u;

const BUDGET: readonly (readonly [RegExp, ProfileBudget])[] = [
  [
    /\b(?:splurge|treat ourselves|go all out|fancy dinner|ball(?:ing)? out|no expense spared|bougie|five[- ]star|5[- ]star)\b/u,
    'splurge',
  ],
  [
    /\b(?:mid[- ]range|nothing too fancy|not too fancy|reasonabl[ey] priced|moderately priced)\b/u,
    'mid',
  ],
  [
    /\b(?:on a budget|budget[- ]friendly|keep it cheap|cheap eats|cheap(?:er)? (?:options|places|spots|eats)|nothing (?:too |that |super )?(?:expensive|pricey|spendy)|not (?:too |that |super )?(?:expensive|pricey|spendy)|tight budget)\b/u,
    'cheap',
  ],
];

// ---------- relationships ----------

const RELATION_WORDS: readonly (readonly [string, RelationshipWord])[] = [
  ['mother-in-law', 'in_law'],
  ['father-in-law', 'in_law'],
  ['sister-in-law', 'in_law'],
  ['brother-in-law', 'in_law'],
  ['grandmother', 'grandparent'],
  ['grandfather', 'grandparent'],
  ['best friend', 'best_friend'],
  ['flatmate', 'roommate'],
  ['housemate', 'roommate'],
  ['roommate', 'roommate'],
  ['colleague', 'colleague'],
  ['coworker', 'colleague'],
  ['co-worker', 'colleague'],
  ['teammate', 'teammate'],
  ['daughter', 'daughter'],
  ['brother', 'brother'],
  ['sister', 'sister'],
  ['sibling', 'sibling'],
  ['grandma', 'grandparent'],
  ['grandpa', 'grandparent'],
  ['granny', 'grandparent'],
  ['cousin', 'cousin'],
  ['mother', 'mom'],
  ['father', 'dad'],
  ['auntie', 'aunt'],
  ['bestie', 'best_friend'],
  ['roomie', 'roommate'],
  ['friend', 'friend'],
  ['buddy', 'friend'],
  ['uncle', 'uncle'],
  ['child', 'child'],
  ['aunt', 'aunt'],
  ['boss', 'boss'],
  ['mom', 'mom'],
  ['mum', 'mom'],
  ['mam', 'mom'],
  ['dad', 'dad'],
  ['son', 'son'],
  ['kid', 'child'],
  ['sis', 'sister'],
  ['bro', 'brother'],
  ['bff', 'best_friend'],
];
const RELATION_OF = new Map(RELATION_WORDS);
/**
 * Partner and romance words: recognised only so they are never misread and
 * never stored about anyone (T-304 round 2).
 */
const PARTNER_TERMS: readonly string[] = [
  'girlfriend',
  'boyfriend',
  'fiancée',
  'fiancee',
  'fiancé',
  'fiance',
  'husband',
  'partner',
  'spouse',
  'hubby',
  'wifey',
  'wife',
  'crush',
  'date',
  'bae',
  'bf',
  'gf',
  'ex',
];
const PARTNER_SET = new Set(PARTNER_TERMS);
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const RELATION_ALT = [...RELATION_WORDS.map(([w]) => w), ...PARTNER_TERMS]
  .sort((a, b) => b.length - a.length)
  .map(esc)
  .join('|');
const PARTNER_ANY = new RegExp(
  String.raw`\b(?:my|our)\s+(?:${PARTNER_TERMS.filter(
    (w) => w !== 'date' && w !== 'ex' && w !== 'crush',
  )
    .map(esc)
    .join('|')})\b`,
  'u',
);
const RELATION_ADJ = String.raw`(?:(?:little|big|baby|older|younger|twin|lil|step|half|kid)[\s-]+)?`;

const FAMILY_WORDS = new Set<RelationshipWord>([
  'parent',
  'mom',
  'dad',
  'child',
  'son',
  'daughter',
  'sibling',
  'sister',
  'brother',
  'grandparent',
  'cousin',
  'aunt',
  'uncle',
  'in_law',
]);
const FRIEND_WORDS = new Set<RelationshipWord>(['friend', 'best_friend', 'roommate', 'teammate']);
const WORK_WORDS = new Set<RelationshipWord>(['colleague', 'boss']);

/** What a relationship word says about the group's kind (partner words: see `partner`). */
export function kindOfRelationship(word: RelationshipWord): StatedGroupKind | undefined {
  if (FAMILY_WORDS.has(word)) return 'family';
  if (FRIEND_WORDS.has(word)) return 'friends';
  if (WORK_WORDS.has(word)) return 'work';
  return undefined;
}

/** Roster members a relationship can be about: active, set up, not a guest, not the speaker. */
function others(msg: ProfileMessage): Member[] {
  return msg.members.filter(
    (m) =>
      m.memberId !== msg.sender.memberId &&
      m.active &&
      m.leftAt === undefined &&
      m.role !== 'guest' &&
      !isOnboardingPending(m),
  );
}

function namesOf(m: Member): string[] {
  const full = normalizeProfileText(m.displayName);
  const first = full.split(' ')[0] ?? '';
  return [...new Set([full, first])].filter((n) => n.length >= 2);
}

function relationships(
  t: string,
  msg: ProfileMessage,
): {
  readonly rels: { readonly to: MemberId; readonly word: RelationshipWord }[];
  readonly partner: boolean;
} {
  const out = new Map<MemberId, RelationshipWord>();
  let partner = PARTNER_ANY.test(t);
  for (const m of others(msg)) {
    const names = namesOf(m).map(esc).join('|');
    if (names.length === 0) continue;
    const forward = new RegExp(
      String.raw`\bmy\s+${RELATION_ADJ}(${RELATION_ALT})\s*,?\s+(?:${names})\b`,
      'u',
    ).exec(t);
    const backward = new RegExp(
      String.raw`\b(?:${names})(?:\s+is|'s)\s+my\s+${RELATION_ADJ}(${RELATION_ALT})\b`,
      'u',
    ).exec(t);
    const hit = forward?.[1] ?? backward?.[1];
    if (hit !== undefined) {
      // a partner word is never a relationship about anyone
      if (PARTNER_SET.has(hit)) {
        partner = true;
        continue;
      }
      const word = RELATION_OF.get(hit);
      if (word !== undefined) out.set(m.memberId, word);
      continue;
    }
    // A member whose name on the roster IS the word ("Dad"): "my dad" is them.
    const own = RELATION_OF.get(normalizeProfileText(m.displayName));
    if (
      own !== undefined &&
      FAMILY_WORDS.has(own) &&
      new RegExp(String.raw`\bmy\s+(?:${esc(normalizeProfileText(m.displayName))})\b`, 'u').test(t)
    )
      out.set(m.memberId, own);
  }
  return { rels: [...out].map(([to, word]) => ({ to, word })), partner };
}

/** `mention` mode: who a "forget that …" names, and whether it is about a relationship. */
function mentionedPeople(
  t: string,
  msg: ProfileMessage,
): { readonly named: MemberId[]; readonly relationTalk: boolean } {
  const named = others(msg)
    .filter((m) => {
      const names = namesOf(m).map(esc).join('|');
      return names.length > 0 && new RegExp(String.raw`\b(?:${names})\b`, 'u').test(t);
    })
    .map((m) => m.memberId);
  const relationTalk = new RegExp(String.raw`\b(?:${RELATION_ALT})s?\b`, 'u').test(t);
  return { named, relationTalk };
}

// ---------- minors (caution only) ----------

/** A child word: someone who is a child by the word itself. */
const KID = String.raw`(?:kids|children|little ones|toddlers?|sons?|daughters?|(?:little|baby|kid)\s+(?:sister|brother|sibling|cousin)s?|nieces?|nephews?|grandkids|grandchildren|grandsons?|granddaughters?|teens|teenagers?)`;
/** ...tied to being on this trip ("bringing my daughter", "our kids are with us"). */
const CHILD_HERE = new RegExp(
  String.raw`\b(?:bringing|bring|brought|taking|traveling with|travelling with|coming with|here with|flying with)\s+(?:my|our|the)\s+(?:\d{1,2}\s+|two\s+|three\s+)?${KID}\b` +
    String.raw`|\b(?:my|our|the)\s+${KID}\s+(?:(?:is|are|will be|'s|'re)\s+)?(?:also\s+)?(?:coming|joining|here|with us|on (?:the|this) trip|tagging along|coming along|in the (?:group|chat)|flying in|arriving)\b`,
  'u',
);
/** School years: "in 8th grade", "in high school". */
const SCHOOL =
  /\b(?:in|at|starts?|starting|finishing)\s+(?:high|middle|elementary|primary|secondary|junior high)\s+school\b|\bin\s+kindergarten\b|\bin\s+(\d{1,2})(?:st|nd|rd|th)\s+grade\b/u;
/** "my 12 year old", "a 9yo", "12-year-old daughter". */
const AGE_NOUN = new RegExp(
  String.raw`\b(?:my|our|his|her|their|a|an)\s+(\d{1,2})[\s-]*(?:(?:years?|yrs?)[\s-]*old|yo|y\/o)\b|\b(\d{1,2})[\s-]*(?:years?|yrs?)[\s-]*old\s+(?:${KID}|kid|child|boy|girl|son|daughter)\b`,
  'gu',
);
/**
 * After "she's 12": only an age shape. Never a unit or measure ("3 beers
 * deep", "2 drinks in", "6 foot", "5'9", "10 minutes away").
 */
const DAYS = String.raw`(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|the weekend)`;
const MONTHS = String.raw`(?:january|february|march|april|may|june|july|august|september|october|november|december)`;
const AGE_AFTER = String.raw`(?=\s*(?:$|[,.!?;)]|(?:years?|yrs?)\b|yo\b|y\/o|now\b|and\b(?!\s+\d)(?!\s+a\s+half\s+(?:hours?|hrs?|minutes?|mins?|days?|weeks?|months?|miles?|km|kilometers?))|so\b|but\b|too\b|btw\b|lol\b|haha\b|jk\b|tomorrow\b|today\b|soon\b|on\s+${DAYS}\b|in\s+${MONTHS}\b|next\s+(?:week|month|year|${DAYS})\b|this\s+(?:week|month|year|${DAYS})\b))`;

/** Ages said as words: only ten to seventeen are read (smaller numbers are too often counts). */
const AGE_WORDS: Readonly<Record<string, number>> = {
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
};
const AGE_NUM = String.raw`(\d{1,2}|${Object.keys(AGE_WORDS).join('|')})`;
/** `AGE_NUM` without the capture group (lists of ages, T-426). */
const AGE_NUM_SRC = String.raw`(?:\d{1,2}|${Object.keys(AGE_WORDS).join('|')})`;
const ageOf = (raw: string): number => AGE_WORDS[raw] ?? Number(raw);

/** Words that put a number in brackets or commas without it being an age ("gate (12)", "table, 12,"). */
const NOT_A_PERSON = new Set([
  'gate',
  'table',
  'room',
  'rooms',
  'flight',
  'seat',
  'seats',
  'platform',
  'terminal',
  'bus',
  'line',
  'row',
  'page',
  'item',
  'step',
  'day',
  'days',
  'week',
  'number',
  'no',
  'pm',
  'am',
  'ok',
  'okay',
  'yes',
  'so',
  'and',
  'or',
  'of',
  'the',
  'to',
  'for',
  'at',
  'is',
  'was',
  'were',
  'are',
  'us',
  'pax',
  'people',
  'tickets',
  'euros',
  'dollars',
  'bucks',
  'eur',
  'usd',
  'total',
  'price',
  'bill',
  'tab',
  'level',
  'floor',
  'track',
  'bay',
  'stop',
  'exit',
  'route',
]);
/** "lily (14)", "lily, 13, is coming". */
const AGE_ASIDE = /\b(\p{L}[\p{L}'-]*)\s*(?:\((\d{1,2})\)|,\s*(\d{1,2})\s*,)/gu;
/** "she is a minor", "he's underage", "she's under 18". */
const MINOR_WORDS =
  /\b(?:is|'s|are|'re)\s+(?:still\s+)?(?:a\s+)?minors?\b(?!\s+(?:issue|issues|problem|problems|thing|things|detail|details|change|changes|inconvenience|injury|injuries|delay|delays|fix|fixes|note|key|league|road|role|chord|scratch))|\bunder-?age\b|\bunder\s+18\b/u;

/** An explicit joke marker: "we're in high school lol jk". */
const JOKING = /\b(?:jk|j\/k|just\s+kidding|kidding)\b/u;

/**
 * Lane round 2 (both reviewers): under-18 age shapes the flag used to miss.
 * Caution only: these can only ever SET the flag (and block an occasion), so
 * a false set is preferred over a miss. Guarded against the obvious adult
 * lines: an ordinal needs a person's possessive before it and never a venue
 * ("the 5th birthday of the bar", "the bar's 5th birthday", "our 10th
 * anniversary" is not a birthday); the sender's own age and "<kid> is N" use
 * `AGE_AFTER`, so a unit never reads as an age ("i'm 16 minutes away").
 */
const YOUNG_WHO = String.raw`(?:kid|kiddo|child|son|daughter|stepson|stepdaughter|sister|brother|sis|bro|sibling|niece|nephew|cousin|grandson|granddaughter|grandkid|grandchild|baby|boy|girl|teen|teenager|little one|youngest|oldest|eldest)`;
const NOT_A_PERSON_OWNER = String.raw`(?:bar|bars|restaurant|club|pub|cafe|café|shop|store|company|business|brand|blog|podcast|hotel|place|venue|band|festival|show|event|app|website|site|church|school|team)`;
const YOUNG_ORDINAL = new RegExp(
  String.raw`(?:(?<!\b${NOT_A_PERSON_OWNER})'s|\b(my|our|his|her|their|your))\s+(\p{L}+\s+)?(\d{1,2})(?:st|nd|rd|th)\s+(?:birthday|bday|b-day)\b(\s+(?:here|abroad|away|overseas)\b)?`,
  'gu',
);
const SWEET_16 = /\bsweet\s+(?:16|sixteen)\b/u;

/**
 * T-426: plural kin nouns with one or more ages ("the kids are 8 and 11",
 * "the twins are both 12", "my daughters are 9, 12 and 15"), "under N" ("the
 * kids are all under 10") and "a teenager" / "teens" / "toddlers" after a kin
 * word or a pronoun. Caution only: any age under 18 SETS the flag. `AGE_AFTER`
 * keeps units out ("the boys are 2 hours away", "tickets are 8 and 11 euros").
 */
const KIDS_PLURAL = String.raw`(?:kids|kiddos|children|boys|girls|sons|daughters|twins|triplets|nieces|nephews|grandkids|grandchildren|grandsons|granddaughters|siblings|sisters|brothers|cousins|little ones|teens|teenagers|stepkids|stepsons|stepdaughters)`;
const ARE = String.raw`(?:\s+are|'re|\s+will\s+be|\s+turn|\s+are\s+turning|\s+just\s+turned|\s+turned)`;
const AGE_LIST = String.raw`${AGE_NUM_SRC}(?:\s*(?:,|and|&|,\s*and)\s*${AGE_NUM_SRC})*`;
const KIDS_AGES = new RegExp(
  String.raw`\b${KIDS_PLURAL}${ARE}\s+(?:both\s+|all\s+|only\s+|just\s+|aged\s+)*(${AGE_LIST})\b(?:${AGE_AFTER}|(?=\s+by\s+(?:then|now|the\s+trip|summer)\b))`,
  'gu',
);
/** Round 2 of lane age-2: "the kids, 8 and 11, are coming", "we have two kids (8 and 11)". */
const KIDS_ASIDE = new RegExp(
  String.raw`\b${KIDS_PLURAL}\s*(?:,\s*(${AGE_LIST})\s*(?:,|$)|\(\s*(${AGE_LIST})(?:\s*(?:years?|yrs?)(?:\s+old)?|\s*y\/?o)?\s*\))`,
  'gu',
);
const KIDS_UNDER = new RegExp(
  String.raw`\b(?:${KIDS_PLURAL}|${YOUNG_WHO}|she|he|they)(?:\s+is|'s|${ARE})\s+(?:both\s+|all\s+|still\s+|only\s+|just\s+)*under\s+(\d{1,2})\b${AGE_AFTER}`,
  'gu',
);
const KIDS_TEEN = new RegExp(
  String.raw`\b(?:${KIDS_PLURAL}|${YOUNG_WHO}|she|he|they)(?:\s+is|'s|${ARE})\s+(?:both\s+|all\s+|still\s+|only\s+|just\s+)*(?:a\s+)?(?:teenagers?|teens?|toddlers?|preteens?|tweens?)\b(?!\s+(?:at\s+heart|in\s+spirit)\b)`,
  'u',
);

function youngAgeShape(t: string): boolean {
  if (SWEET_16.test(t)) return true;
  for (const m of t.matchAll(YOUNG_ORDINAL)) {
    const n = Number(m[3]);
    // T-425 (narrowed by both reviews): only "my"/"our" directly before a 1st to 5th birthday
    // followed by here / abroad / away / overseas counts birthdays spent away ("my 2nd birthday
    // here"); every other ordinal under 18 sets the flag, as before ("my 3rd birthday in
    // barcelona" too: an accepted false set; "my 16th birthday here" always)
    const own = (m[1] === 'my' || m[1] === 'our') && m[2] === undefined;
    if (own && m[4] !== undefined && n <= 5) continue;
    if (Number.isFinite(n) && n >= 1 && n < 18) return true;
  }
  for (const m of t.matchAll(KIDS_AGES)) {
    for (const a of (m[1] ?? '').split(/\s*(?:,|and|&)\s*/u)) {
      const n = ageOf(a.trim());
      if (Number.isFinite(n) && n >= 0 && n < 18) return true;
    }
  }
  for (const m of t.matchAll(KIDS_ASIDE)) {
    for (const a of (m[1] ?? m[2] ?? '').split(/\s*(?:,|and|&)\s*/u)) {
      const n = ageOf(a.trim());
      if (Number.isFinite(n) && n >= 0 && n < 18) return true;
    }
  }
  for (const m of t.matchAll(KIDS_UNDER)) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n >= 1 && n <= 18) return true;
  }
  if (KIDS_TEEN.test(t)) return true;
  const who = new RegExp(
    String.raw`\b${YOUNG_WHO}(?:'s)?(?:\s+is|\s+just\s+turned|\s+turned|\s+turns|\s+is\s+turning|'s\s+turning|\s+will\s+be|\s+will\s+turn)\s+(?:only\s+|just\s+)?${AGE_NUM}\b${AGE_AFTER}` +
      String.raw`|\bi(?:'?m|\s+am|\s+turn|\s+just\s+turned|\s+turned|\s+am\s+turning|'m\s+turning|'ll\s+be|\s+will\s+be|\s+will\s+turn)\s+(?:only\s+|just\s+)?${AGE_NUM}\b${AGE_AFTER}`,
    'gu',
  );
  for (const m of t.matchAll(who)) {
    const n = ageOf(m[1] ?? m[2] ?? '');
    if (Number.isFinite(n) && n >= 1 && n < 18) return true;
  }
  return false;
}

function minorHint(t: string, msg: ProfileMessage): boolean {
  // Explicit ages first: a joke marker never hides one ("my daughter is 16 jk
  // she's 15", "i was kidding about bars, my son is 14"). When unsure: set it.
  if (MINOR_WORDS.test(t)) return true;
  if (youngAgeShape(t)) return true;
  for (const m of t.matchAll(AGE_NOUN)) {
    const n = Number(m[1] ?? m[2]);
    if (Number.isFinite(n) && n >= 0 && n < 18) return true;
  }
  for (const m of t.matchAll(AGE_ASIDE)) {
    if (NOT_A_PERSON.has(m[1] ?? '')) continue;
    const n = Number(m[2] ?? m[3]);
    if (Number.isFinite(n) && n >= 1 && n < 18) return true;
  }
  const subjects = [
    'she',
    'he',
    'they',
    String.raw`my\s+${RELATION_ADJ}(?:${RELATION_ALT})`,
    String.raw`our\s+(?:son|daughter|kid|youngest|oldest|eldest)`,
    ...msg.members.flatMap(namesOf).map(esc),
  ].join('|');
  const re = new RegExp(
    String.raw`\b(?:${subjects})(?:'s|\s+is|\s+just\s+turned|\s+turned|\s+turns|\s+is\s+turning|'s\s+turning|\s+will\s+be|\s+will\s+turn)\s+(?:only\s+|just\s+)?${AGE_NUM}\b${AGE_AFTER}`,
    'gu',
  );
  for (const m of t.matchAll(re)) {
    const n = ageOf(m[1] ?? '');
    if (Number.isFinite(n) && n >= 1 && n < 18) return true;
  }
  // Shapes with no explicit age: an explicit joke marker vetoes them only
  // ("we're in high school lol jk").
  if (JOKING.test(t)) return false;
  if (CHILD_HERE.test(t)) return true;
  const school = SCHOOL.exec(t);
  return school !== null && (school[1] === undefined || Number(school[1]) <= 12);
}

// ---------- the reader ----------

/**
 * What one member's own group-lane words say about the group. Pure.
 * `stated` items need the message to be addressed to Trav.
 */
export function readProfileMessage(msg: ProfileMessage): ProfileObservation {
  const raw = msg.text;
  const mention = msg.mode === 'mention';
  // The caution flag first: it only ever adds care, so a message that teaches
  // nothing else (too long, injection-shaped, rule talk) still sets it.
  const capped = raw.length > PROFILE_MESSAGE_MAX * 5 ? raw.slice(0, PROFILE_MESSAGE_MAX * 5) : raw;
  const hint = !mention && minorHint(normalizeProfileText(capped).replace(LOOK_ALIKES, ' '), msg);
  const skip = (skipped: NonNullable<ProfileObservation['skipped']>): ProfileObservation => ({
    ...EMPTY_OBSERVATION,
    minorHint: hint,
    skipped,
  });
  if (raw.length > PROFILE_MESSAGE_MAX) return skip('too_long');
  if (detectInjection(raw).some((h) => !CHAT_OK_PATTERNS.has(h.pattern))) return skip('injection');
  const addressed = mention || isAddressedToTrav(raw);
  const t = normalizeProfileText(raw).replace(LOOK_ALIKES, ' ');
  if (t.length === 0) return EMPTY_OBSERVATION;
  if (RULE_TALK.test(t)) return skip('rules');

  const notKinds = new Set<StatedGroupKind>();
  for (const m of t.matchAll(NOT_KIND)) {
    const k = kindOfWord(m[1] ?? '');
    if (k !== undefined) notKinds.add(k);
  }
  const kinds: Stated<StatedGroupKind>[] = [];
  // Stated only from the anchored "we're …" shape said to Trav; the rest is evidence.
  const said = addressed && !mention ? STATED_KIND.exec(t) : null;
  const saidKind =
    said === null
      ? undefined
      : said[1] !== undefined
        ? statedKindWord(said[1])
        : said[2] !== undefined
          ? said[2] === 'family' || new RegExp(String.raw`^${KIN_PAIR}$`, 'u').test(said[2])
            ? 'family'
            : 'friends'
          : said[3] !== undefined
            ? 'work'
            : undefined;
  const tailOk = said !== null && STATED_TAIL.test(t.slice(said.index + said[0].length).trim());
  if (saidKind !== undefined && !notKinds.has(saidKind))
    kinds.push({ value: saidKind, stated: tailOk });
  for (const [re, kind] of KIND_PATTERNS) {
    if (notKinds.has(kind) || !re.test(t)) continue;
    // people who are not on this trip ("the kids at the next table", "back home") say nothing
    if (kind === 'family' && ELSEWHERE.test(t)) continue;
    if (kinds.some((k) => k.value === kind)) continue;
    kinds.push({ value: kind, stated: mention });
    // "a mix of family and friends" is not also a family
    if (kind === 'mixed') break;
  }

  const occasions: Stated<GroupOccasion>[] = [];
  // T-338: never a trip purpose from a line that corrects a birth date or birthday, states an age
  // under 18, or hints a minor
  const ageTalk = hint || ageFixOrMinorAge(t);
  for (const [re, occ] of ageTalk ? [] : OCCASIONS) {
    if (!re.test(t)) continue;
    occasions.push({ value: occ, stated: addressed });
    const k = OCCASION_KIND[occ];
    if (k !== undefined && !notKinds.has(k) && !kinds.some((x) => x.value === k))
      kinds.push({ value: k, stated: false });
    break;
  }

  // Unaddressed lines are evidence only, as on main (correctness review round 2 of the lane:
  // a one-message "said" path read sarcasm as said); only a line addressed to Trav is said.
  const like = mention || LIKE_CUE.test(t);
  const dislike = !mention && DISLIKE_CUE.test(t);
  const interests: (Stated<ProfileInterest> & { negative: boolean })[] = [];
  if (like || dislike) {
    for (const [re, interest] of INTERESTS) {
      if (!re.test(t)) continue;
      interests.push({ value: interest, stated: addressed, negative: dislike });
    }
  }

  const pace: Stated<ProfilePace>[] = PACE.filter(([re]) => re.test(t)).map(([, value]) => ({
    value,
    stated: addressed,
  }));

  const budgetHit = MONEY_TROUBLE.test(t) ? undefined : BUDGET.find(([re]) => re.test(t));

  const rels = relationships(t, msg);
  const body = normalizeProfileText(raw);
  const talk =
    !mention && isAddressedToTrav(raw)
      ? {
          short: body.length <= 40,
          long: body.length >= 160,
          emoji: /\p{Extended_Pictographic}/u.test(raw),
        }
      : undefined;

  return {
    kinds,
    notKinds: addressed ? [...notKinds] : [],
    occasions,
    interests,
    pace,
    ...(budgetHit !== undefined ? { budget: { value: budgetHit[1], stated: addressed } } : {}),
    relationships: rels.rels,
    ...(rels.partner ? { partner: true } : {}),
    ...(mention ? mentionedPeople(t, msg) : {}),
    minorHint: hint,
    ...(talk !== undefined ? { talk } : {}),
  };
}
