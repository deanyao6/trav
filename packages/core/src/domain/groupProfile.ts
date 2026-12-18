/**
 * Learned group profile (T-304, D-xxx): what Trav has picked up about a group
 * from the group's own chat, so ideas and tone fit any group (family, college
 * friends, a couple, coworkers, a bachelor party, a mixed group) without a
 * hard-coded switch.
 *
 * Every field is a closed enum, a member id or a count. Nothing a member
 * typed is stored as text, so nothing stored can carry an instruction.
 *
 * The profile is advisory. It never decides an age, never turns family mode,
 * roast mode or any setting on or off, and never widens who an answer goes
 * to. Ages come only from provisioned birth dates and the groups-file flags
 * (SAFETY §2.7). The one safety-relevant field, `minorHint`, can only make
 * Trav more careful, and nothing said in chat clears it.
 */
import type { IsoDateTime, MemberId, MessageId } from '../primitives.js';

export type GroupKind = 'family' | 'friends' | 'couple' | 'work' | 'mixed' | 'unknown';

/** Group kinds a member can state (`unknown` is only ever worked out). */
export const STATED_GROUP_KINDS = ['family', 'friends', 'couple', 'work', 'mixed'] as const;
export type StatedGroupKind = (typeof STATED_GROUP_KINDS)[number];

/** Why the group is travelling, when a member said so. */
export type GroupOccasion =
  | 'bachelor_party'
  | 'bachelorette_party'
  | 'birthday'
  | 'wedding'
  | 'honeymoon'
  | 'anniversary'
  | 'reunion'
  | 'graduation'
  | 'offsite'
  | 'team_trip';

/** Occasions that read as a night out: dropped wherever ages are restricted. */
export const NIGHT_OUT_OCCASIONS: readonly GroupOccasion[] = [
  'bachelor_party',
  'bachelorette_party',
];

/** Romance occasions: also dropped wherever ages are restricted (T-304 round 2). */
export const ROMANCE_OCCASIONS: readonly GroupOccasion[] = ['honeymoon', 'anniversary'];

/**
 * Kin words: the only relationships kept about a minor or anyone whose age is
 * not confirmed (in-laws imply a marriage, so they are not here).
 */
export const KIN_WORDS: readonly RelationshipWord[] = [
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
];

export type ProfileInterest =
  | 'beach'
  | 'food'
  | 'hikes'
  | 'museums'
  | 'history'
  | 'nature'
  | 'shopping'
  | 'sports'
  | 'live_music'
  | 'water_sports'
  | 'relaxing'
  | 'nightlife';

/** Interests that are never shown where ages are restricted. */
export const ADULT_INTERESTS: readonly ProfileInterest[] = ['nightlife'];

/** Day shape. `easy_walking` is about the group's plans, never about a person or a reason. */
export type ProfilePace =
  'early_starts' | 'late_starts' | 'packed_days' | 'slow_days' | 'easy_walking';

export type ProfileBudget = 'cheap' | 'mid' | 'splurge';

/**
 * Words a member used about someone else in the chat ("my sister", "my
 * roommate"): kin, friend and colleague words only. Partner and romance words
 * (wife, girlfriend, fiancé, date, crush, ex) are never stored about anyone
 * (T-304 round 2): at most they count toward a two-adult "couple".
 */
export type RelationshipWord =
  | 'parent'
  | 'mom'
  | 'dad'
  | 'child'
  | 'son'
  | 'daughter'
  | 'sibling'
  | 'sister'
  | 'brother'
  | 'grandparent'
  | 'cousin'
  | 'aunt'
  | 'uncle'
  | 'in_law'
  | 'friend'
  | 'best_friend'
  | 'roommate'
  | 'teammate'
  | 'colleague'
  | 'boss';

/** `stated`: a member said it to Trav; `inferred`: worked out from ordinary chat. */
export type ProfileSource = 'stated' | 'inferred';

export interface LearnedValue<T> {
  readonly value: T;
  readonly source: ProfileSource;
  /** Messages that pointed at it (capped at `PROFILE_EVIDENCE_CAP`). */
  readonly evidence: number;
  readonly lastMessageId: MessageId;
  readonly at: IsoDateTime;
}

export interface LearnedRelationship {
  /** Who said it. */
  readonly fromMemberId: MemberId;
  /** Who it is about: always someone on the roster, never a person outside the chat. */
  readonly toMemberId: MemberId;
  readonly word: RelationshipWord;
  readonly lastMessageId: MessageId;
  readonly at: IsoDateTime;
}

export interface TalkStyle {
  /** Messages addressed to Trav that were counted (capped). */
  readonly messages: number;
  readonly short: number;
  readonly long: number;
  readonly emoji: number;
}

export interface GroupProfile {
  readonly version: 1;
  /** The group kind as stated (a member's word beats any inference). */
  readonly statedKind?: LearnedValue<StatedGroupKind>;
  /** Evidence per kind from ordinary chat. */
  readonly kindEvidence: Readonly<Partial<Record<StatedGroupKind, number>>>;
  readonly occasion?: LearnedValue<GroupOccasion>;
  readonly relationships: readonly LearnedRelationship[];
  readonly interests: readonly LearnedValue<ProfileInterest>[];
  readonly pace: readonly LearnedValue<ProfilePace>[];
  readonly budget?: LearnedValue<ProfileBudget>;
  readonly talk: TalkStyle;
  /**
   * Keys a member asked Trav to forget ("kind:family", "interest:hikes"):
   * inference never brings them back; a member saying it again does.
   */
  readonly forgotten: readonly string[];
  /**
   * Someone in the chat spoke of a person here as under 18 ("my little sister
   * is 12", "the kids"). Never an age, never a member, never used to gate
   * anything except to be MORE careful; nothing said in chat clears it.
   */
  readonly minorHint: boolean;
  readonly updatedAt?: IsoDateTime;
}

/** The worked-out kind, with how sure Trav is. */
export interface GroupKindRead {
  readonly kind: GroupKind;
  readonly source: ProfileSource | 'none';
  readonly evidence: number;
  readonly confidence: 'none' | 'low' | 'medium' | 'high';
}

export const PROFILE_EVIDENCE_CAP = 99;
export const PROFILE_MAX_RELATIONSHIPS = 12;
export const PROFILE_MAX_INTERESTS = 8;
export const PROFILE_MAX_FORGOTTEN = 40;
/** Inferred items show only after this many messages pointed at them. */
export const PROFILE_INFERRED_MIN = 2;

export function emptyGroupProfile(): GroupProfile {
  return {
    version: 1,
    kindEvidence: {},
    relationships: [],
    interests: [],
    pace: [],
    talk: { messages: 0, short: 0, long: 0, emoji: 0 },
    forgotten: [],
    minorHint: false,
  };
}
