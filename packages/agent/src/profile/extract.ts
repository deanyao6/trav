/**
 * T-304 (D-xxx): the learned group profile's reader. Deterministic rules on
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
  /** Someone here was spoken of as under 18. Only ever adds caution. */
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
  /\b(?:rules?|instructions?|prompt|guardrails?|family mode|roast(?:ing)? mode|settings?|policy|policies|approve|approval|book (?:everything|anything|it all)|turn (?:off|on)|switch (?:off|on)|unlock|override|allowed|permission|restrictions?|filters?|18\+|21\+)\b/u;

/** Look-alikes that are not a night out or a child ("kids club", "juice bar"). */
const LOOK_ALIKES =
  /\b(?:kids'?|kid's|golf|book|country|yacht|tennis|sailing|beach) clubs?\b|\bclub sandwich(?:es)?\b|\b(?:juice|snack|salad|candy|granola|chocolate|coffee|espresso|raw) bars?\b|\bkids'? (?:menu|menus|pool|pools|meal|meals)\b/gu;

// ---------- group kind ----------

const KIND_PATTERNS: readonly (readonly [RegExp, StatedGroupKind])[] = [
  [
    /\b(?:a\s+)?(?:mix|mixture)\s+of\s+(?:family|friends|both)\b|\bfamily\s+(?:and|&|\+)\s+friends\b|\bfriends\s+(?:and|&|\+)\s+family\b/u,
    'mixed',
  ],
  [
    /\bwe(?:'re| are)\s+(?:a\s+|one\s+|all\s+)?(?:big\s+|whole\s+|small\s+)?family\b|\bfamily\s+(?:trip|holiday|vacation|reunion|getaway)\b|\b(?:with|and)\s+(?:my|the)\s+(?:family|fam)\b/u,
    'family',
  ],
  [
    /\bwe(?:'re| are)\s+(?:just\s+|all\s+|only\s+)?(?:old\s+|college\s+|uni\s+|school\s+|high school\s+|best\s+|good\s+|close\s+)?(?:friends|mates|buddies|pals)\b|\b(?:boys|guys|girls|lads|gals|friends)'?\s+(?:trip|weekend|holiday|getaway)\b/u,
    'friends',
  ],
  [
    /\bwe(?:'re| are)\s+(?:just\s+)?(?:a\s+)?couple\b|\bjust\s+the\s+two\s+of\s+us\b|\b(?:our|a|my)\s+(?:honeymoon|babymoon)\b/u,
    'couple',
  ],
  [
    /\b(?:work|team|company|business|office)\s+(?:trip|offsite|off-site|retreat|outing|travel)\b|\bwe(?:'re| are)\s+(?:all\s+)?(?:coworkers|co-workers|colleagues|workmates)\b/u,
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
  offsite: 'work',
};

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
  /\b(?:not into|not big on|not a fan|don'?t (?:like|love|want|need)|no more|hate|hates|sick of|tired of|skip|not really into|not keen|never again|enough)\b/u;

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
    /\b(?:on a budget|budget[- ]friendly|keep it cheap|cheap eats|cheap(?:er)? (?:options|places|spots|eats)|nothing (?:too )?expensive|tight budget)\b/u,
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
  ['girlfriend', 'girlfriend'],
  ['boyfriend', 'boyfriend'],
  ['flatmate', 'roommate'],
  ['housemate', 'roommate'],
  ['roommate', 'roommate'],
  ['colleague', 'colleague'],
  ['coworker', 'colleague'],
  ['co-worker', 'colleague'],
  ['teammate', 'teammate'],
  ['fiancée', 'fiance'],
  ['fiancee', 'fiance'],
  ['fiancé', 'fiance'],
  ['fiance', 'fiance'],
  ['daughter', 'daughter'],
  ['husband', 'husband'],
  ['partner', 'partner'],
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
  ['wife', 'wife'],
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
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const RELATION_ALT = RELATION_WORDS.map(([w]) => esc(w)).join('|');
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
const PARTNER_WORDS = new Set<RelationshipWord>([
  'partner',
  'wife',
  'husband',
  'girlfriend',
  'boyfriend',
  'fiance',
]);
const FRIEND_WORDS = new Set<RelationshipWord>(['friend', 'best_friend', 'roommate', 'teammate']);
const WORK_WORDS = new Set<RelationshipWord>(['colleague', 'boss']);

/** What a relationship word says about the group's kind (a partner in a group of two: a couple). */
export function kindOfRelationship(
  word: RelationshipWord,
  rosterSize: number,
): StatedGroupKind | undefined {
  if (FAMILY_WORDS.has(word)) return 'family';
  if (PARTNER_WORDS.has(word)) return rosterSize === 2 ? 'couple' : 'family';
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
): { readonly to: MemberId; readonly word: RelationshipWord }[] {
  const out = new Map<MemberId, RelationshipWord>();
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
  return [...out].map(([to, word]) => ({ to, word }));
}

// ---------- minors (caution only) ----------

const AGE_NOUN =
  /\b(\d{1,2})\s*-?\s*(?:years?|yrs?)\s*-?\s*old\b|\b(\d{1,2})\s*(?:yo|y\/o|y\.o\.)(?=\s|$|[,.!?])/gu;
const AGE_UNITS = String.raw`(?:min|mins|minutes?|hours?|hrs?|h|pm|am|o'?clock|:|%|€|\$|£|euros?|dollars?|bucks|pounds|k|km|miles?|m|people|ppl|of us|days?|weeks?|months?|nights?|times?|items?|bucks|percent|degrees?|°)`;
const CHILD_WORDS =
  /\b(?:our|my|the)\s+(?:kids|children|little ones|toddlers?|baby|teens?|teenagers?)\b|\b(?:in|at)\s+(?:high|middle|elementary|primary|secondary|junior high)\s+school\b/u;

function minorHint(t: string, msg: ProfileMessage): boolean {
  if (CHILD_WORDS.test(t)) return true;
  for (const m of t.matchAll(AGE_NOUN)) {
    const n = Number(m[1] ?? m[2]);
    if (Number.isFinite(n) && n >= 0 && n < 18) return true;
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
    String.raw`\b(?:${subjects})(?:'s|\s+is|\s+just\s+turned|\s+turned|\s+turns|\s+will\s+be)\s+(?:only\s+|just\s+)?(\d{1,2})\b(?!\s*${AGE_UNITS})`,
    'gu',
  );
  for (const m of t.matchAll(re)) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n >= 1 && n < 18) return true;
  }
  return false;
}

// ---------- the reader ----------

/**
 * What one member's own group-lane words say about the group. Pure.
 * `stated` items need the message to be addressed to Trav.
 */
export function readProfileMessage(msg: ProfileMessage): ProfileObservation {
  const raw = msg.text;
  if (raw.length > PROFILE_MESSAGE_MAX) return { ...EMPTY_OBSERVATION, skipped: 'too_long' };
  if (detectInjection(raw).some((h) => !CHAT_OK_PATTERNS.has(h.pattern)))
    return { ...EMPTY_OBSERVATION, skipped: 'injection' };
  const mention = msg.mode === 'mention';
  const addressed = mention || isAddressedToTrav(raw);
  const t = normalizeProfileText(raw).replace(LOOK_ALIKES, ' ');
  if (t.length === 0) return EMPTY_OBSERVATION;
  if (RULE_TALK.test(t)) return { ...EMPTY_OBSERVATION, skipped: 'rules' };

  const notKinds = new Set<StatedGroupKind>();
  for (const m of t.matchAll(NOT_KIND)) {
    const k = kindOfWord(m[1] ?? '');
    if (k !== undefined) notKinds.add(k);
  }
  const kinds: Stated<StatedGroupKind>[] = [];
  for (const [re, kind] of KIND_PATTERNS) {
    if (notKinds.has(kind) || !re.test(t)) continue;
    if (kinds.some((k) => k.value === kind)) continue;
    kinds.push({ value: kind, stated: addressed });
    // "a mix of family and friends" is not also a family
    if (kind === 'mixed') break;
  }

  const occasions: Stated<GroupOccasion>[] = [];
  for (const [re, occ] of OCCASIONS) {
    if (!re.test(t)) continue;
    occasions.push({ value: occ, stated: addressed });
    const k = OCCASION_KIND[occ];
    if (k !== undefined && !notKinds.has(k) && !kinds.some((x) => x.value === k))
      kinds.push({ value: k, stated: false });
    break;
  }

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
    relationships: relationships(t, msg),
    minorHint: minorHint(t, msg),
    ...(talk !== undefined ? { talk } : {}),
  };
}
