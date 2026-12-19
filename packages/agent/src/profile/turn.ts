/**
 * T-304 (D-088): what the loop calls. Two entry points, both rules only:
 *
 * - `observeGroupMessage`: every member's own group-lane line (addressed or
 *   not) is read and folded into the group's profile. Never a reply, a DM, an
 *   audit row or a model call. DMs, guests, forwarded and pasted text never
 *   reach it (the loop's guard), and a message that is a profile command is
 *   left to the command.
 * - `profileCommandTurn`: "@trav what do you know about us?", "@trav forget
 *   that we like hiking", "@trav forget what you know about us", "@trav we're
 *   not a family, just friends". Any member (not a guest) may ask or correct:
 *   the profile decides nothing, so a correction needs no lead (D-088).
 *   Returns undefined when the line is not one of these, or a "forget that …"
 *   names nothing the profile could hold, so the journal's own "forget" still
 *   gets it.
 */
import type {
  Group,
  GroupStore,
  IsoDateTime,
  Member,
  MessageId,
  StatedGroupKind,
} from '@trav/core';
import { safety } from '@trav/core';
import { readProfileMessage, normalizeProfileText } from './extract.js';
import type { ProfileObservation } from './extract.js';
import {
  applyObservation,
  forgetEverything,
  forgetMemberInProfile,
  clearMinorHint,
  coupleOk,
  forgetMentioned,
  learnFromMessage,
  profileView,
} from './profile.js';
import type { ProfileView } from './profile.js';
import {
  GROUP_PROFILE_CAREFUL_SYSTEM,
  GROUP_PROFILE_SYSTEM,
  groupProfileBlock,
  groupProfileIdeasNote,
} from './render.js';
import type { ContentBlock, ModelMessage } from '../model/client.js';
import { loadGroupProfile, saveGroupProfile } from './store.js';
import {
  droppedLabels,
  profileForgotText,
  profileKindAckText,
  profileSummaryText,
  PROFILE_CLEARED_TEXT,
} from './text.js';

export type ProfileCommand =
  | { readonly type: 'what' }
  | { readonly type: 'forget_all' }
  | { readonly type: 'forget'; readonly target: string }
  | { readonly type: 'kind'; readonly kind?: StatedGroupKind; readonly not?: StatedGroupKind };

const ABOUT_US = String.raw`(?:about\s+(?:us|this\s+group|the\s+group|our\s+group|all\s+of\s+us|everyone\s+here))`;

const WHAT = new RegExp(
  String.raw`^(?:so\s+|ok\s+|okay\s+)?(?:what\s+do\s+you\s+(?:know|remember|think\s+you\s+know)|what\s+have\s+you\s+(?:learned|learnt|picked\s+up|figured\s+out|got)|what(?:'s|\s+is)\s+your\s+(?:read|take)\s+on|what\s+do\s+you\s+have\s+on|tell\s+me\s+what\s+you\s+know)\s+${ABOUT_US}\s*\??$` +
    String.raw`|^what\s+kind\s+of\s+(?:group|crew|bunch)\s+(?:are\s+we|do\s+you\s+think\s+we\s+are)\s*\??$`,
  'u',
);

const FORGET_ALL = new RegExp(
  String.raw`^(?:please\s+)?(?:forget|clear|wipe|delete)\s+(?:everything|all|what|whatever|anything)(?:\s+(?:you(?:'ve)?\s+(?:know|learned|learnt|picked\s+up|figured\s+out)|you\s+have\s+(?:learned|learnt|picked\s+up)))?\s+${ABOUT_US}(?:\s+please)?\s*[.!]?$`,
  'u',
);

/**
 * "forget that we like hiking": only a profile-shaped target ("we like / we're
 * into / we're X / i'm dean's cousin / henry is my brother"). Anything about
 * a plan, a day, a booking, money or a time ("forget the beach plan", "scratch
 * the hike tomorrow") is never the profile's: the journal and the model get it.
 */
const FORGET =
  /^(?:please\s+)?forget\s+(?:that\s+|about\s+how\s+|the\s+(?:part|bit)\s+(?:about|where)\s+)(.{2,120}?)(?:\s+please)?\s*[.!]?$/u;
const PROFILE_SHAPED =
  /^(?:(?:we|we're|we are|we've|i|i'm|i am|the group|our group|everyone|all of us)\b|my\s+[\p{L}-]+\s+[\p{L}-]+|[\p{L}-]+(?:'s|\s+is)\s+my\b)/u;
const NOT_PROFILE =
  /\b(?:plans?|booking|booked|book|reservations?|reserved|tickets?|expenses?|payments?|paid|pay|owe|owes|receipts?|flights?|hotels?|itinerary|schedule|tomorrow|tonight|today|yesterday|morning|afternoon|evening|monday|tuesday|wednesday|thursday|friday|saturday|sunday|o'clock|day\s+\d+)\b|\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b|[€$£]/u;

const KIND_WORD = String.raw`(?:(?:a|an|one)\s+)?(?:big\s+|whole\s+|old\s+|college\s+|uni\s+|school\s+|best\s+|good\s+|close\s+|work\s+)?(family|friends|mates|buddies|pals|couple|coworkers|co-workers|colleagues|team|mix(?:\s+of\s+family\s+and\s+friends)?|mixed\s+group)(?:\s+(?:group|trip|crew))?(?:\s+of\s+(?:\d+|two|three|four|five|six|seven|eight|nine|ten))?`;
const LEAD = String.raw`^(?:actually|no|nah|fyi|btw|just\s+so\s+you\s+know|for\s+the\s+record)?[\s,]*`;
const NOT_THEN = new RegExp(
  String.raw`${LEAD}(?:we'?re|we\s+are)\s+not\s+${KIND_WORD}(?:\s*[,;.]?\s*(?:we'?re\s+|we\s+are\s+)?(?:just\s+|only\s+)?${KIND_WORD})?\s*[.!]?$`,
  'u',
);
const IS_THEN = new RegExp(
  String.raw`${LEAD}(?:we'?re|we\s+are)\s+(?:just\s+|only\s+|all\s+)?${KIND_WORD}(?:\s*[,;]?\s*not\s+${KIND_WORD})?\s*[.!]?$`,
  'u',
);

function kindOf(word: string | undefined): StatedGroupKind | undefined {
  if (word === undefined) return undefined;
  if (word === 'family') return 'family';
  if (/^(?:friends|mates|buddies|pals)$/u.test(word)) return 'friends';
  if (word === 'couple') return 'couple';
  if (/^(?:coworkers|co-workers|colleagues|team)$/u.test(word)) return 'work';
  if (word.startsWith('mix')) return 'mixed';
  return undefined;
}

/** A whole addressed line that asks about or corrects the profile. Rules only. */
export function parseProfileCommand(text: string): ProfileCommand | undefined {
  const t = normalizeProfileText(text).replace(/[\s?.!]+$/u, (m) => (m.includes('?') ? '?' : ''));
  if (t.length === 0 || t.length > 160) return undefined;
  if (WHAT.test(t)) return { type: 'what' };
  if (FORGET_ALL.test(t)) return { type: 'forget_all' };
  const not = NOT_THEN.exec(t);
  if (not !== null) {
    const no = kindOf(not[1]);
    const yes = kindOf(not[2]);
    if (no !== undefined)
      return { type: 'kind', not: no, ...(yes !== undefined && yes !== no ? { kind: yes } : {}) };
  }
  const is = IS_THEN.exec(t);
  if (is !== null) {
    const yes = kindOf(is[1]);
    const no = kindOf(is[2]);
    if (yes !== undefined)
      return { type: 'kind', kind: yes, ...(no !== undefined && no !== yes ? { not: no } : {}) };
  }
  const f = FORGET.exec(t);
  if (f?.[1] !== undefined && PROFILE_SHAPED.test(f[1]) && !NOT_PROFILE.test(f[1]))
    return { type: 'forget', target: f[1] };
  return undefined;
}

export interface ProfileTurnInput {
  readonly store: Pick<GroupStore, 'runtime' | 'groups'>;
  readonly group: Group;
  readonly members: readonly Member[];
  readonly me: Member;
  readonly now: IsoDateTime;
  readonly messageId: MessageId;
}

/** Family mode, an unconfirmed age, or a known minor: no nightlife anywhere in the profile's output. */
export function groupAgeRestricted(
  group: Group,
  members: readonly Member[],
  now: IsoDateTime,
): boolean {
  return (
    safety.isFamilyMode(group, members, now) ||
    safety.groupAgeUnconfirmed(group, members, now) ||
    safety.groupHasMinor(members, now)
  );
}

/** People in the chat as the roster counts them: active, set up, not a guest. */
function inTheChat(members: readonly Member[]): number {
  return members.filter(
    (m) => m.active && m.leftAt === undefined && m.role !== 'guest' && m.onboarding !== 'pending',
  ).length;
}

/** Folds one member's own group-lane line into the profile (never throws past the caller's guard). */
export function observeGroupMessage(
  input: ProfileTurnInput & { readonly text: string },
): ProfileObservation {
  if (parseProfileCommand(input.text) !== undefined) return emptyObs();
  const before = loadGroupProfile(input.store, input.group.groupId);
  const { profile: after, observation } = learnFromMessage(before, {
    text: input.text,
    sender: input.me,
    members: input.members,
    // SC-53: the attestation counts only outside family mode
    allAdultsConfirmed: safety.adultsAttested(input.group, input.members, input.now),
    familyMode: safety.isFamilyMode(input.group, input.members, input.now),
    messageId: input.messageId,
    now: input.now,
  });
  if (after !== before) saveGroupProfile(input.store, input.group.groupId, after);
  if (after.minorHint) mirrorAgeCaution(input.store, input.group.groupId, true);
  return observation;
}

/**
 * The caution flag, mirrored into the group's settings so every roast gate
 * reads it (`safety.groupRoastBlock` → `age_hint`). Never touches `roastMode`.
 */
function mirrorAgeCaution(
  store: Pick<GroupStore, 'groups'>,
  groupId: Group['groupId'],
  on: boolean,
): void {
  const g = store.groups.get(groupId);
  if (g === undefined || (g.settings.profileAgeCaution === true) === on) return;
  const { profileAgeCaution: _old, ...settings } = g.settings;
  store.groups.update({ ...g, settings: on ? { ...settings, profileAgeCaution: true } : settings });
}

/**
 * T-421: the group as every gate should read it. The profile's caution flag is
 * the source; `settings.profileAgeCaution` is its mirror for core (the roast
 * gates, `safety.leadCanConfirmAdults`). A write from an older copy of the
 * group can drop the mirror, so the loop calls this once per turn: a flag the
 * profile holds and the mirror lost is put back (stored, and in the group
 * returned). It only ever turns the mirror on (fail closed); clearing stays
 * with a lead's "everyone's 18+" (`clearProfileMinorHint`). A failed write
 * still returns the copy with the mirror set; a failed profile read returns
 * the copy with the mirror set too (fail closed, safety review of fb91260).
 */
export function withAgeCautionMirror(
  store: Pick<GroupStore, 'runtime' | 'groups'>,
  group: Group,
): Group {
  if (group.settings.profileAgeCaution === true) return group;
  let hint: boolean;
  try {
    hint = loadGroupProfile(store, group.groupId).minorHint;
  } catch {
    // fail closed: an unreadable profile may hold the flag, so this turn reads it as set
    // (in the copy only; nothing is stored, and the next readable turn decides again)
    return { ...group, settings: { ...group.settings, profileAgeCaution: true } };
  }
  if (!hint) return group;
  try {
    mirrorAgeCaution(store, group.groupId, true);
  } catch {
    // the copy below still carries it for this turn
  }
  return { ...group, settings: { ...group.settings, profileAgeCaution: true } };
}

/**
 * T-423: the same repair for a scheduled job (Morning After, recaps, Wrapped,
 * notices), which reads the group from the store rather than from a turn. The
 * loop wraps every job in this: a mirror a stale write dropped is put back in
 * the store before the job's roast and nightlife gates read it (only ever on).
 * Review of 5abe1ba: when the profile can't be read, the job runs cautioned:
 * the mirror is set for the length of the job and taken off afterwards (only
 * if this set it and the profile still doesn't say so), so nothing sticks
 * from a transient failure.
 */
export async function withJobAgeCaution<T>(
  store: Pick<GroupStore, 'runtime' | 'groups'>,
  groupId: Group['groupId'],
  run: () => Promise<T>,
): Promise<T> {
  const g = store.groups.get(groupId);
  if (g === undefined || g.settings.profileAgeCaution === true) return run();
  let hint: boolean | 'unreadable';
  try {
    hint = loadGroupProfile(store, groupId).minorHint;
  } catch {
    hint = 'unreadable';
  }
  if (hint === false) return run();
  mirrorAgeCaution(store, groupId, true);
  if (hint === true) return run();
  try {
    return await run();
  } finally {
    let still: boolean;
    try {
      still = loadGroupProfile(store, groupId).minorHint;
    } catch {
      still = false; // still unreadable: the next turn reads it as set (withAgeCautionMirror)
    }
    if (!still) mirrorAgeCaution(store, groupId, false);
  }
}

function emptyObs(): ProfileObservation {
  return {
    kinds: [],
    notKinds: [],
    occasions: [],
    interests: [],
    pace: [],
    relationships: [],
    minorHint: false,
  };
}

/** The profile as the group may see it right now. */
export function groupProfileViewOf(
  store: Pick<GroupStore, 'runtime'>,
  group: Group,
  members: readonly Member[],
  now: IsoDateTime,
): ProfileView {
  return profileView(loadGroupProfile(store, group.groupId), {
    members,
    now,
    ageRestricted: groupAgeRestricted(group, members, now),
    // SC-53: the attestation counts only outside family mode
    allAdultsConfirmed: safety.adultsAttested(group, members, now),
    familyMode: safety.isFamilyMode(group, members, now),
  });
}

/** The caution flag: someone in the chat spoke of a person here as under 18. */
export function profileMinorHint(store: Pick<GroupStore, 'runtime'>, group: Group): boolean {
  return loadGroupProfile(store, group.groupId).minorHint;
}

/**
 * Does the caution flag gate anything (age-restricted turns, family-safe
 * ideas)? Only where ages are already unconfirmed (D-088 r2): in a group whose
 * every member is a confirmed adult it only adds the fixed caution line, and
 * never loosens or silences anything.
 */
export function profileHintGates(
  store: Pick<GroupStore, 'runtime'>,
  group: Group,
  members: readonly Member[],
  now: IsoDateTime,
): boolean {
  return profileMinorHint(store, group) && safety.groupAgeUnconfirmed(group, members, now);
}

/** A lead's "@trav everyone's 18+" went through: the caution flag goes too. */
export function clearProfileMinorHint(
  store: Pick<GroupStore, 'runtime' | 'groups'>,
  groupId: Group['groupId'],
  now: IsoDateTime,
): void {
  const p = loadGroupProfile(store, groupId);
  const next = clearMinorHint(p, now);
  if (next !== p) saveGroupProfile(store, groupId, next);
  mirrorAgeCaution(store, groupId, false);
}

export interface ProfileTurnOut {
  readonly text: string;
  readonly note: string;
}

/** Runs a profile command; undefined ⇒ not ours (the loop carries on). */
export function runProfileCommand(
  input: ProfileTurnInput,
  cmd: ProfileCommand,
): ProfileTurnOut | undefined {
  const { store, group, members, me, now } = input;
  const restricted = groupAgeRestricted(group, members, now);
  const profile = loadGroupProfile(store, group.groupId);
  switch (cmd.type) {
    case 'what': {
      // T-337: what provisioning says counts too, in family mode (the people in the chat
      // counted, nobody named, no age). Lane round 2: "a family" only when the setup says so (a
      // guardian, or a member linked to one); a groups-file family mode on friends is "an
      // all-ages group". A stated kind is shown as stated (kindPhrase). Where anyone may be
      // under 18 the example fits that.
      const familyMode = safety.isFamilyMode(group, members, now);
      const n = inTheChat(members);
      const setupFamily = members.some(
        (m) =>
          m.active &&
          m.leftAt === undefined &&
          (m.role === 'guardian' || m.guardianMemberId !== undefined),
      );
      return {
        text: profileSummaryText(groupProfileViewOf(store, group, members, now), {
          restricted,
          ...(familyMode ? (setupFamily ? { familyOf: n } : { allAgesOf: n }) : {}),
        }),
        note: 'profile:what',
      };
    }
    case 'forget_all':
      saveGroupProfile(store, group.groupId, forgetEverything(profile, now));
      return { text: PROFILE_CLEARED_TEXT, note: 'profile:forget_all' };
    case 'forget': {
      const target = readProfileMessage({
        text: cmd.target,
        sender: me,
        members,
        mode: 'mention',
      });
      if (target.skipped !== undefined) return undefined;
      const res = forgetMentioned(profile, target, me.memberId, now);
      if (res.dropped.length === 0) return undefined;
      saveGroupProfile(store, group.groupId, res.profile);
      return {
        text: profileForgotText(droppedLabels(res.dropped, restricted)),
        note: 'profile:forget',
      };
    }
    case 'kind': {
      let next = profile;
      if (cmd.not !== undefined)
        next = applyObservation(
          next,
          { ...emptyObs(), notKinds: [cmd.not] },
          {
            fromMemberId: me.memberId,
            messageId: input.messageId,
            now,
            coupleOk: coupleOk(members, now),
          },
        );
      if (cmd.kind !== undefined)
        next = applyObservation(
          next,
          { ...emptyObs(), kinds: [{ value: cmd.kind, stated: true }] },
          {
            fromMemberId: me.memberId,
            messageId: input.messageId,
            now,
            coupleOk: coupleOk(members, now),
          },
        );
      if (next !== profile) saveGroupProfile(store, group.groupId, next);
      return {
        text: profileKindAckText(
          // "couple" is learned only for two confirmed adults: never said back otherwise
          cmd.kind === 'couple' && !coupleOk(members, now) ? undefined : cmd.kind,
          cmd.not,
          safety.isFamilyMode(group, members, now),
          restricted,
        ),
        note: 'profile:kind',
      };
    }
  }
}

/** "delete my data": relationships said by or about the member go. */
export function forgetMemberProfile(
  store: Pick<GroupStore, 'runtime'>,
  groupId: Group['groupId'],
  memberId: Member['memberId'],
): void {
  const p = loadGroupProfile(store, groupId);
  const next = forgetMemberInProfile(p, memberId);
  if (next !== p) saveGroupProfile(store, groupId, next);
}

/** The morning ideas call's one profile line (names nobody), or nothing when there is none. */
export function ideasProfileOf(
  store: Pick<GroupStore, 'runtime'>,
  group: Group,
  members: readonly Member[],
  now: IsoDateTime,
): { readonly groupProfile?: string } {
  const note = groupProfileIdeasNote(groupProfileViewOf(store, group, members, now));
  return note === undefined ? {} : { groupProfile: note };
}

/** The loop's one call per member group line (T-304): a failure is swallowed, never the turn's. */
export function observeSafely(input: ProfileTurnInput & { readonly text: string }): void {
  try {
    observeGroupMessage(input);
  } catch {
    // the profile is advisory: a store or reader failure never touches the turn
  }
}

/** The loop's profile command step: the reply line, or undefined (not a profile command). */
export function profileAsk(text: string, input: ProfileTurnInput): ProfileTurnOut | undefined {
  const cmd = parseProfileCommand(text);
  return cmd === undefined ? undefined : runProfileCommand(input, cmd);
}

/**
 * A model turn's system prompt and member turn with the profile (T-304, as
 * T-272's list, D-079): the caution line when the hint is set outside family
 * mode (every mode: system text never changes an offline script key); the
 * data block as a second text block of the member's turn, and its fixed
 * system line, only on a live group-lane turn that is not an adults-only
 * route. With nothing learned, both come back unchanged.
 */
export function withGroupProfile(input: {
  readonly store: Pick<GroupStore, 'runtime'>;
  readonly group: Group;
  readonly members: readonly Member[];
  readonly now: IsoDateTime;
  readonly lane: 'group' | 'dm';
  readonly system: string;
  readonly first: ModelMessage;
  readonly hint: boolean;
  readonly live: boolean;
  readonly redact: (text: string) => string;
}): { readonly system: string; readonly first: ModelMessage } {
  let system = input.system;
  if (input.hint && !safety.isFamilyMode(input.group, input.members, input.now))
    system = `${system}\n${GROUP_PROFILE_CAREFUL_SYSTEM}`;
  const block =
    input.lane === 'group' && input.live
      ? groupProfileBlock(groupProfileViewOf(input.store, input.group, input.members, input.now))
      : undefined;
  if (block === undefined) return { system, first: input.first };
  const head: ContentBlock[] =
    typeof input.first.content === 'string'
      ? [{ type: 'text', text: input.first.content }]
      : [...input.first.content];
  return {
    system: `${system}\n${GROUP_PROFILE_SYSTEM}`,
    first: {
      role: input.first.role,
      content: [...head, { type: 'text', text: input.redact(block) }],
    },
  };
}
