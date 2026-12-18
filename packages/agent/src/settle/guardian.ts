/**
 * T-170 r3 (D-055): the lead's DM answer to "who's covering Sam's share?"
 * (`guardianAsk`, sent at most once per minor per trip). Rules only, never the
 * model: a short reply naming one active adult member ("me", "Chase", "chase's
 * got it") sets each minor's `guardianMemberId`, and Trav confirms in one DM
 * line. Anything longer or naming nobody is not an answer: the turn goes on.
 */
import type { IsoDateTime, Member, MemberId } from '@trav/core';
import { safety } from '@trav/core';
import { stripInvisible } from '../untrusted.js';

/** At most this many words in a reply read as the answer. */
const MAX_WORDS = 6;

const SELF =
  /^(?:me|mine|myself|on me|i am|i'?m|im|i will|i'?ll|i can|i got (?:it|them|her|him)|i'?ve got (?:it|them|her|him)|i'?ll cover (?:it|them|her|him)|i'?ll take (?:it|them|her|him)|me i guess|i'?ll do it|i'?m covering(?: it| them| her| him)?)$/u;

function plain(text: string): string {
  return stripInvisible(text)
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[.!?,;:]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** An adult who can carry a minor's share: active, on the trip's roster, age known and 18+. */
export function canBeGuardian(m: Member, now: IsoDateTime): boolean {
  return (
    m.active &&
    m.leftAt === undefined &&
    m.role !== 'guest' &&
    m.onboarding === undefined &&
    !safety.isMinor(m, now) &&
    !safety.isAgeUnknown(m, now)
  );
}

export type GuardianAnswer =
  | { readonly kind: 'set'; readonly guardian: Member }
  /** It named a member who can't carry the share (a minor, someone whose age is unknown). */
  | { readonly kind: 'not_adult' };

/**
 * The lead's reply read as a guardian, or undefined when it isn't plainly one.
 * `me` is the lead who was asked; `minors` the ones the question was about.
 */
export function parseGuardianAnswer(
  text: string,
  me: Member,
  members: readonly Member[],
  minors: readonly MemberId[],
  now: IsoDateTime,
): GuardianAnswer | undefined {
  const t = plain(text);
  if (t.length === 0 || t.split(' ').length > MAX_WORDS) return undefined;
  if (SELF.test(t)) return canBeGuardian(me, now) ? { kind: 'set', guardian: me } : undefined;
  const words = ` ${t.replace(/'s\b/gu, '')} `;
  const named = members.filter((m) => {
    if (minors.includes(m.memberId) || m.onboarding !== undefined) return false;
    const full = m.displayName.toLowerCase();
    const first = full.split(' ')[0] ?? full;
    return words.includes(` ${full} `) || words.includes(` ${first} `);
  });
  if (named.length !== 1) return undefined;
  const g = named[0]!;
  return canBeGuardian(g, now) ? { kind: 'set', guardian: g } : { kind: 'not_adult' };
}

function andList(names: readonly string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? ''}`;
}

/** The one-line DM confirmation (VOICE §8: "their share", never a gendered pronoun). */
export function guardianSetText(
  minorNames: readonly string[],
  guardianName: string | null,
): string {
  const whose = guardianName === null ? 'your' : `${guardianName}'s`;
  const share = minorNames.length === 1 ? 'share goes' : 'shares go';
  return `got it, ${andList(minorNames)}'s ${share} on ${whose} tab. settle-up can go ahead`;
}

export const GUARDIAN_NOT_ADULT_TEXT = 'that has to be an adult on the trip. who should it be?';
