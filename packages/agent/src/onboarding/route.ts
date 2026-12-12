/**
 * T-170 r3 (D-055): which group a DM belongs to, for a handle that has rows in
 * more than one group. One resolver for the agent and the server (STOP, START
 * and "delete my data" resolve the group the agent would).
 *
 * 1. A quote-reply or tapback goes to the group whose DM it points at.
 * 2. Otherwise the DM goes to the one group with an open question it is a
 *    valid answer to: a setup step (name or age), the trip-prefs question, the
 *    guardian question, or (a member's) a recent yes/no question from Trav.
 * 3. Valid for two or more, one of them setup, prefs or the guardian
 *    question: ambiguous. The caller asks "is that for the lisbon chat or the
 *    barcelona one?" and never guesses, so a "yes" meant for one group never
 *    completes another's age step.
 * 4. Valid for none: an open setup step gets its re-ask when no other group
 *    has a question open; otherwise the usual rule (the group with a current
 *    trip, then the first).
 */
import type { Group, IsoDateTime, Member, MemberId, Stores } from '@trav/core';
import { isOnboardingPending, parseIso } from '@trav/core';
import { ANSWER_WINDOW_MS, isNotAnAnswer, isSkip } from '../prefs/flow.js';
import { getOpenAsk } from '../prefs/store.js';
import { parseGuardianAnswer } from '../settle/guardian.js';
import { readSetup } from './flow.js';
import { parseAgeAnswer, parseNameAnswer, yesNo } from './parse.js';

export interface DmRouteDeps {
  readonly stores: Stores;
  readonly now: IsoDateTime;
  /** Trav sent this message id in this member row's DM (a quote-reply or tapback target). */
  sentInDm(groupId: string, memberId: MemberId, messageId: string): boolean;
  /** Trav asked this member a question in their DM recently (a generic yes/no). */
  openDmQuestion(groupId: string, memberId: MemberId): boolean;
  /** The guardian question open for this lead in this group: the minors it is about. */
  guardianOpen(groupId: string, memberId: MemberId): readonly MemberId[];
}

export interface DmRouteInput {
  readonly sender: string;
  /** The DM's text; a tapback is read as "yes" / "no" by the caller. */
  readonly text?: string;
  readonly targetMessageId?: string;
}

export type DmRoute =
  | { readonly kind: 'group'; readonly group: Group }
  | {
      readonly kind: 'ambiguous';
      readonly groups: readonly Group[];
      /** What a caller that can't ask (the server's commands) uses. */
      readonly fallback: Group;
    };

type Open = 'setup' | 'prefs' | 'guardian' | 'yesno';

interface Row {
  readonly g: Group;
  readonly m: Member;
  readonly open: readonly Open[];
  readonly accepts: readonly Open[];
  readonly setupAt: number;
}

/** The usual rule: the group with a current trip, then the first. */
function usual(stores: Stores, groups: readonly Group[], now: IsoDateTime): Group | undefined {
  return groups.find((g) => stores.group.trips.current(g.groupId, now) !== undefined) ?? groups[0];
}

function rowOf(deps: DmRouteDeps, g: Group, m: Member, text: string | undefined): Row {
  const { stores, now } = deps;
  const open: Open[] = [];
  const accepts: Open[] = [];
  let setupAt = 0;
  if (isOnboardingPending(m)) {
    const s = readSetup(stores, m);
    if (s !== undefined && (s.step === 'name' || s.step === 'age')) {
      open.push('setup');
      setupAt = s.dmAt !== undefined ? parseIso(s.dmAt) : 0;
      if (text !== undefined) {
        const ok =
          s.step === 'age'
            ? parseAgeAnswer(text) !== undefined
            : parseNameAnswer(text) !== undefined ||
              (s.hint !== undefined && yesNo(text) !== undefined);
        if (ok) accepts.push('setup');
      }
    }
    return { g, m, open, accepts, setupAt };
  }
  const ask = getOpenAsk(stores, m);
  if (ask !== undefined && parseIso(now) - parseIso(ask.askedAt) <= ANSWER_WINDOW_MS) {
    open.push('prefs');
    if (text !== undefined && (isSkip(text) || !isNotAnAnswer(text))) accepts.push('prefs');
  }
  const minors = deps.guardianOpen(g.groupId, m.memberId);
  if (minors.length > 0) {
    open.push('guardian');
    const members = stores.group.members.listByGroup(g.groupId);
    if (text !== undefined && parseGuardianAnswer(text, m, members, minors, now) !== undefined)
      accepts.push('guardian');
  }
  if (deps.openDmQuestion(g.groupId, m.memberId)) {
    open.push('yesno');
    if (text !== undefined && yesNo(text) !== undefined) accepts.push('yesno');
  }
  return { g, m, open, accepts, setupAt };
}

/**
 * The group for a DM from `input.sender`, among the groups that have a row
 * for that handle. Undefined: no group has one. Pure (reads only).
 */
export function routeDm(deps: DmRouteDeps, input: DmRouteInput): DmRoute | undefined {
  const { stores, now } = deps;
  const candidates = stores.group.groups
    .list()
    .filter((g) => stores.group.members.getBySenderId(g.groupId, input.sender) !== undefined);
  const fallback = usual(stores, candidates, now);
  if (fallback === undefined) return undefined;
  if (candidates.length === 1) return { kind: 'group', group: fallback };
  const rows = candidates.map((g) =>
    rowOf(deps, g, stores.group.members.getBySenderId(g.groupId, input.sender)!, input.text),
  );

  // 1. A quote-reply or tapback goes where the message it points at was sent.
  if (input.targetMessageId !== undefined) {
    const hit = rows.find((r) => deps.sentInDm(r.g.groupId, r.m.memberId, input.targetMessageId!));
    if (hit !== undefined) return { kind: 'group', group: hit.g };
  }

  // 2-3. The one group whose open question this answers; several ⇒ ask which.
  const accepting = rows.filter((r) => r.accepts.length > 0);
  if (accepting.length === 1) return { kind: 'group', group: accepting[0]!.g };
  if (accepting.length > 1) {
    const flowOwned = accepting.some((r) => r.accepts.some((a) => a !== 'yesno'));
    if (flowOwned) return { kind: 'ambiguous', groups: accepting.map((r) => r.g), fallback };
    return {
      kind: 'group',
      group:
        usual(
          stores,
          accepting.map((r) => r.g),
          now,
        ) ?? fallback,
    };
  }

  // 4. An answer to nothing: a setup step's re-ask only when nothing else is open.
  const otherOpen = rows.some((r) => r.open.some((o) => o !== 'setup'));
  const setups = rows.filter((r) => r.open.includes('setup'));
  if (!otherOpen && setups.length > 0) {
    const latest = [...setups].sort(
      (a, b) => b.setupAt - a.setupAt || (a.g.groupId < b.g.groupId ? 1 : -1),
    )[0]!;
    return { kind: 'group', group: latest.g };
  }
  const members = rows.filter((r) => !isOnboardingPending(r.m)).map((r) => r.g);
  return { kind: 'group', group: usual(stores, members, now) ?? fallback };
}

/** "is that for the lisbon crew chat or the barcelona one?" (group names as words only). */
export function whichGroupText(names: readonly string[]): string {
  if (names.length === 2) return `is that for the ${names[0]} chat or the ${names[1]} one?`;
  return `is that for the ${names.slice(0, -1).join(', ')} or ${names[names.length - 1] ?? ''} chat?`;
}

/** The group a reply to `whichGroupText` names (its name, or a 3+ letter word of it), if exactly one. */
export function pickNamedGroup(
  text: string,
  groups: readonly Group[],
  plainName: (g: Group) => string,
): Group | undefined {
  const t = ` ${text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()} `;
  const hits = groups.filter((g) => {
    const name = plainName(g).toLowerCase();
    if (name.length > 0 && t.includes(` ${name} `)) return true;
    return name
      .split(' ')
      .filter((w) => w.length >= 3 && !['the', 'and', 'chat', 'group', 'trip'].includes(w))
      .some((w) => t.includes(` ${w} `));
  });
  return hits.length === 1 ? hits[0] : undefined;
}
