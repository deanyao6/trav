/**
 * T-304 (D-xxx): where a group's learned profile lives: one GroupStore
 * runtime entry per group (namespace `group_profile`), next to the group's
 * other group-lane state. Not tied to a trip, so it carries over to the
 * group's next trip; "@trav leave" (`Stores.deleteGroup`) deletes it with the
 * group. Never in the PrivateStore, and nothing from a DM is ever written.
 *
 * What is read back is checked field by field against the closed enums, so a
 * hand-edited or stale row can only ever lose items, never add text.
 */
import type {
  GroupId,
  GroupProfile,
  GroupStore,
  LearnedRelationship,
  LearnedValue,
  MemberId,
  MessageId,
  ProfileBudget,
  ProfileInterest,
  ProfilePace,
  RelationshipWord,
  StatedGroupKind,
  GroupOccasion,
  IsoDateTime,
} from '@trav/core';
import {
  emptyGroupProfile,
  PROFILE_EVIDENCE_CAP,
  PROFILE_MAX_FORGOTTEN,
  PROFILE_MAX_INTERESTS,
  PROFILE_MAX_RELATIONSHIPS,
  STATED_GROUP_KINDS,
} from '@trav/core';

export const GROUP_PROFILE_NAMESPACE = 'group_profile';
const KEY = 'profile';

const OCCASIONS: readonly GroupOccasion[] = [
  'bachelor_party',
  'bachelorette_party',
  'birthday',
  'wedding',
  'honeymoon',
  'anniversary',
  'reunion',
  'graduation',
  'offsite',
  'team_trip',
];
const INTERESTS: readonly ProfileInterest[] = [
  'beach',
  'food',
  'hikes',
  'museums',
  'history',
  'nature',
  'shopping',
  'sports',
  'live_music',
  'water_sports',
  'relaxing',
  'nightlife',
];
const PACES: readonly ProfilePace[] = [
  'early_starts',
  'late_starts',
  'packed_days',
  'slow_days',
  'easy_walking',
];
const BUDGETS: readonly ProfileBudget[] = ['cheap', 'mid', 'splurge'];
const WORDS: readonly RelationshipWord[] = [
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
  'partner',
  'wife',
  'husband',
  'girlfriend',
  'boyfriend',
  'fiance',
  'friend',
  'best_friend',
  'roommate',
  'teammate',
  'colleague',
  'boss',
];

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 80): string | undefined =>
  typeof v === 'string' && v.length > 0 && v.length <= max ? v : undefined;
const num = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v)
    ? Math.min(PROFILE_EVIDENCE_CAP, Math.max(0, Math.floor(v)))
    : 0;

function learned<T extends string>(v: unknown, allowed: readonly T[]): LearnedValue<T> | undefined {
  if (!isObj(v)) return undefined;
  const value = allowed.find((a) => a === v['value']);
  const lastMessageId = str(v['lastMessageId']);
  const at = str(v['at'], 40);
  if (value === undefined || lastMessageId === undefined || at === undefined) return undefined;
  return {
    value,
    source: v['source'] === 'stated' ? 'stated' : 'inferred',
    evidence: Math.max(1, num(v['evidence'])),
    lastMessageId: lastMessageId as MessageId,
    at: at as IsoDateTime,
  };
}

function learnedList<T extends string>(
  v: unknown,
  allowed: readonly T[],
  max: number,
): LearnedValue<T>[] {
  if (!Array.isArray(v)) return [];
  const out: LearnedValue<T>[] = [];
  for (const x of v) {
    const l = learned(x, allowed);
    if (l !== undefined && !out.some((o) => o.value === l.value)) out.push(l);
  }
  return out.slice(0, max);
}

/** A stored value back as a profile; anything off-enum is dropped. */
export function parseGroupProfile(v: unknown): GroupProfile {
  if (!isObj(v) || v['version'] !== 1) return emptyGroupProfile();
  const kindEvidence: Partial<Record<StatedGroupKind, number>> = {};
  const ke = isObj(v['kindEvidence']) ? v['kindEvidence'] : {};
  for (const k of STATED_GROUP_KINDS) {
    const n = num(ke[k]);
    if (n > 0) kindEvidence[k] = n;
  }
  const rels: LearnedRelationship[] = [];
  for (const r of Array.isArray(v['relationships']) ? v['relationships'] : []) {
    if (!isObj(r)) continue;
    const from = str(r['fromMemberId']);
    const to = str(r['toMemberId']);
    const word = WORDS.find((w) => w === r['word']);
    const lastMessageId = str(r['lastMessageId']);
    const at = str(r['at'], 40);
    if (from && to && word && lastMessageId && at && from !== to)
      rels.push({
        fromMemberId: from as MemberId,
        toMemberId: to as MemberId,
        word,
        lastMessageId: lastMessageId as MessageId,
        at: at as IsoDateTime,
      });
  }
  const talk = isObj(v['talk']) ? v['talk'] : {};
  const statedKind = learned(v['statedKind'], STATED_GROUP_KINDS);
  const occasion = learned(v['occasion'], OCCASIONS);
  const budget = learned(v['budget'], BUDGETS);
  const updatedAt = str(v['updatedAt'], 40);
  return {
    version: 1,
    ...(statedKind !== undefined ? { statedKind } : {}),
    kindEvidence,
    ...(occasion !== undefined ? { occasion } : {}),
    relationships: rels.slice(-PROFILE_MAX_RELATIONSHIPS),
    interests: learnedList(v['interests'], INTERESTS, PROFILE_MAX_INTERESTS),
    pace: learnedList(v['pace'], PACES, PACES.length),
    ...(budget !== undefined ? { budget } : {}),
    talk: {
      messages: num(talk['messages']),
      short: num(talk['short']),
      long: num(talk['long']),
      emoji: num(talk['emoji']),
    },
    forgotten: (Array.isArray(v['forgotten']) ? v['forgotten'] : [])
      .filter((k): k is string => typeof k === 'string' && /^[a-z_]+:[\w:-]{1,120}$/u.test(k))
      .slice(-PROFILE_MAX_FORGOTTEN),
    minorHint: v['minorHint'] === true,
    ...(updatedAt !== undefined ? { updatedAt: updatedAt as IsoDateTime } : {}),
  };
}

export function loadGroupProfile(
  store: Pick<GroupStore, 'runtime'>,
  groupId: GroupId,
): GroupProfile {
  const row = store.runtime.get(GROUP_PROFILE_NAMESPACE, groupId, KEY);
  return row === undefined ? emptyGroupProfile() : parseGroupProfile(row.value);
}

export function saveGroupProfile(
  store: Pick<GroupStore, 'runtime'>,
  groupId: GroupId,
  profile: GroupProfile,
): void {
  store.runtime.put({
    namespace: GROUP_PROFILE_NAMESPACE,
    groupId,
    tripId: null,
    key: KEY,
    value: profile,
  });
}
