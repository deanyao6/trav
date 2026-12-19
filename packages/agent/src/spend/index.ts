/**
 * T-244 (D-081, VOICE §4.19): what Trav costs to run, for the
 * operator (whoever runs this Mac's Trav) only.
 *
 * - An operator is a member the groups file flags `"operator": true` (an
 *   adult; apps/server refuses a minor). With no operator flagged anywhere on
 *   the machine, the fallback is the leads (role `lead`, never a guardian)
 *   who are CONFIRMED adults (T-307, D-091: `confirmedAdultForSpend`), and
 *   the budget DMs go to the first of them in groups-file order. Nobody of
 *   unknown age ever gets the numbers. An operator is matched by address, so
 *   one person in two chats is one operator.
 * - "spend" (and close forms, `ask.ts`) in an operator's DM gets one
 *   code-written message, answered before any "which chat?" routing: today,
 *   since this trip began, budget left against `TRAV_LIVE_BUDGET_USD`, and
 *   web searches today across every chat. All machine-wide. No model call.
 * - The same unmistakable ask in the group gets one line with no numbers; in
 *   anyone else's DM, one line saying it goes to whoever set Trav up.
 * - When the estimate first crosses 80% of the budget (and again at 100%,
 *   when live calls are refused) every operator address gets one DM, once
 *   per spend file and budget (claimed in `spend-alerts.json` beside
 *   `spend.json`), whichever chat's turn crossed the line.
 *
 * Pure apart from the reader: the loop hooks (`loop.ts`, marked T-244) send
 * the lines through the ordinary send path.
 */
import type { Group, GroupId, IsoDateTime, Member, MemberId, Trip } from '@trav/core';
import { localDate, safety } from '@trav/core';
import type { SpendAlertLevel, SpendRecord } from '../model/client.js';
import { parseSpendAsk } from './ask.js';
import type { SearchFigures } from './say.js';
import {
  SPEND_IN_GROUP_TEXT,
  SPEND_NOT_FOR_YOU_TEXT,
  SPEND_UNAVAILABLE_TEXT,
  spendAlertText,
  spendAnswerText,
  spendFigures,
} from './say.js';

export type { SpendAskKind } from './ask.js';
export { parseSpendAsk } from './ask.js';
export type { SearchFigures, SpendFigures, SpendWindowInput } from './say.js';
export {
  leftUsdText,
  SPEND_IN_GROUP_TEXT,
  SPEND_NOT_FOR_YOU_TEXT,
  SPEND_UNAVAILABLE_TEXT,
  spendAlertText,
  spendAnswerText,
  spendFigures,
  spentSince,
  spentUsdText,
  usedPercent,
} from './say.js';

/** The spend guard as this feature sees it (`createFileSpendGuard` is one). */
export interface SpendReader {
  readonly budgetUsd: number;
  /** Throws (`spend_unavailable`) when the file is damaged or locked. */
  current(): SpendRecord;
  /** Standing claims (pruning stale ones), or 'unreadable' (counts as claimed). */
  alertClaims(): readonly SpendAlertLevel[] | 'unreadable';
  /** True only for the call that claimed `level`. */
  claimAlert(level: SpendAlertLevel): boolean;
}

/**
 * Who runs Trav, from the groups file (apps/server). `operators`: members
 * flagged `"operator": true`, in file order. `leads`: members with role
 * `lead`, in file order (the fallback when nobody is flagged). T-307 r1 #4:
 * apps/server always passes this, with no groups file `{ operators: [],
 * allAdultsGroups: [] }`, so the chat-set `allAdultsConfirmed` never counts
 * for spend numbers on a server.
 */
export interface SpendPeople {
  readonly operators: readonly MemberId[];
  /** Undefined (a server with no groups file): the stores' order. */
  readonly leads?: readonly MemberId[];
  /**
   * T-307: the groups the groups file marks `"allAdults": true`. A lead with
   * no birth date counts as a confirmed adult (with nobody flagged) only in
   * one of these. The file is the only source: "everyone's 18+" said in the
   * chat never widens who sees the numbers. Undefined (no groups file: the
   * simulator, tests): the stored `allAdultsConfirmed` setting.
   */
  readonly allAdultsGroups?: readonly GroupId[];
}

/** For the runtime log: the level and a count only, never an amount or an address. */
export interface SpendAlertEvent {
  readonly type:
    'spend.alert_sent' | 'spend.alert_no_lane' | 'spend.alert_not_sent' | 'spend.alerts_unreadable';
  readonly level: SpendAlertLevel;
  /** DMs that went out (`alert_sent`) or recipients tried (`alert_not_sent`); 0 otherwise. */
  readonly count: number;
}

/** What the feature reads from the stores. */
export interface SpendDirectory {
  readonly groups: () => readonly Group[];
  readonly membersOf: (groupId: string) => readonly Member[];
  readonly member: (memberId: MemberId) => Member | undefined;
}

function usable(m: Member | undefined, now: IsoDateTime): m is Member {
  return m !== undefined && m.active && m.leftAt === undefined && !safety.isMinor(m, now);
}

/**
 * T-307 (D-091): with nobody flagged, is this member a confirmed adult for
 * the spend numbers? Not a minor, and either a readable birth date that says
 * 18 or over, or no birth date at all in a group whose groups file says
 * `"allAdults": true` (`SpendPeople.allAdultsGroups`; without a groups file,
 * the stored `allAdultsConfirmed`). An age band alone (a newcomer's own "yes
 * i'm 18+" in their setup DM) is not enough, and an unreadable birth date
 * is never an adult. Fails closed: an unknown group is not all adults.
 */
export function confirmedAdultForSpend(
  m: Member,
  people: SpendPeople | undefined,
  dir: SpendDirectory,
  now: IsoDateTime,
): boolean {
  if (!usable(m, now) || m.onboarding === 'pending') return false;
  const age = safety.ageOn(m, now);
  if (age !== undefined) return age >= safety.ADULT_AGE;
  if (m.birthDate !== undefined) return false; // unreadable: unknown, never adult
  if (people?.allAdultsGroups !== undefined) return people.allAdultsGroups.includes(m.groupId);
  const group = dir.groups().find((g) => g.groupId === m.groupId);
  // SC-53: the stored attestation never counts in family mode
  return (
    group?.settings !== undefined && safety.adultsAttested(group, dir.membersOf(group.groupId), now)
  );
}

/** T-307: with nobody flagged, a lead who is a confirmed adult. */
function fallbackViewer(
  m: Member | undefined,
  people: SpendPeople | undefined,
  dir: SpendDirectory,
  now: IsoDateTime,
): m is Member {
  return m !== undefined && m.role === 'lead' && confirmedAdultForSpend(m, people, dir, now);
}

/** True when the groups file flags anyone (then only operators get numbers and DMs). */
export function operatorsFlagged(people: SpendPeople | undefined): boolean {
  return (people?.operators.length ?? 0) > 0;
}

/** The addresses that see the numbers. */
export function spendViewerHandles(
  people: SpendPeople | undefined,
  dir: SpendDirectory,
  now: IsoDateTime,
): ReadonlySet<string> {
  const out = new Set<string>();
  if (operatorsFlagged(people)) {
    for (const id of people!.operators) {
      const m = dir.member(id);
      if (usable(m, now)) out.add(m.senderId);
    }
    return out;
  }
  for (const g of dir.groups())
    for (const m of dir.membersOf(g.groupId))
      if (fallbackViewer(m, people, dir, now)) out.add(m.senderId);
  return out;
}

/**
 * May this member see the numbers? With an operator flagged: an operator's
 * address (unchanged). With nobody flagged (T-307): the address of a lead who
 * is a confirmed adult, and the asking row itself a confirmed adult (the same
 * address with an unknown age in another chat is not enough), and never on a
 * debounce-merged burst (`mergedBurst`: two lines joined are not one plain
 * ask). Forwarded lines never reach here (the loop drops them first).
 */
export function seesSpend(
  me: Member,
  people: SpendPeople | undefined,
  dir: SpendDirectory,
  now: IsoDateTime,
  opts: { readonly mergedBurst?: boolean } = {},
): boolean {
  if (!usable(me, now)) return false;
  if (!operatorsFlagged(people)) {
    if (opts.mergedBurst === true) return false;
    if (!confirmedAdultForSpend(me, people, dir, now)) return false;
  }
  return spendViewerHandles(people, dir, now).has(me.senderId);
}

/**
 * Who gets the budget DM: every operator address once (the first member row
 * for that address, in file order), or with nobody flagged the first lead
 * who is a confirmed adult (T-307) in groups-file order (`people.leads`;
 * without it, the stores' order). Nobody qualifies: nobody gets it.
 */
export function alertRecipients(
  people: SpendPeople | undefined,
  dir: SpendDirectory,
  now: IsoDateTime,
): Member[] {
  if (operatorsFlagged(people)) {
    const seen = new Set<string>();
    const out: Member[] = [];
    for (const id of people!.operators) {
      const m = dir.member(id);
      if (!usable(m, now) || seen.has(m.senderId)) continue;
      seen.add(m.senderId);
      out.push(m);
    }
    return out;
  }
  const order =
    people?.leads ?? dir.groups().flatMap((g) => dir.membersOf(g.groupId).map((m) => m.memberId));
  for (const id of order) {
    const m = dir.member(id);
    if (fallbackViewer(m, people, dir, now)) return [m];
  }
  return [];
}

/** The level the estimate has reached, if any (a zero budget never alerts). */
export function spendAlertLevel(totalUsd: number, budgetUsd: number): SpendAlertLevel | undefined {
  if (!(budgetUsd > 0)) return undefined;
  if (totalUsd >= budgetUsd) return 100;
  if (totalUsd >= budgetUsd * 0.8) return 80;
  return undefined;
}

export interface SpendTurnInput {
  readonly text: string;
  readonly lane: 'group' | 'dm';
  /** The ask was named (`at_mention`, `leading_name`) or in a DM (`dm_lane`). */
  readonly named: boolean;
  /** `seesSpend` for the sender. */
  readonly sees: boolean;
  readonly trip: Trip | null;
  readonly now: IsoDateTime;
  readonly reader: SpendReader | undefined;
  readonly searches: SearchFigures;
  readonly offline: boolean;
}

export interface SpendTurn {
  readonly text: string;
  /** `spend:answer`, `spend:group`, `spend:not_for_you`, `spend:unavailable`. */
  readonly note: string;
}

/**
 * The line for a spend ask, or undefined when this isn't one for this sender
 * and lane (the turn then runs as it always did). The `operator_only` forms
 * count only in the DM of someone who sees the numbers.
 */
export function spendTurn(input: SpendTurnInput): SpendTurn | undefined {
  if (!input.named) return undefined;
  const kind = parseSpendAsk(input.text);
  if (kind === undefined) return undefined;
  const numbers = input.lane === 'dm' && input.sees;
  if (kind === 'operator_only' && !numbers) return undefined;
  if (input.lane === 'group') return { text: SPEND_IN_GROUP_TEXT, note: 'spend:group' };
  if (!numbers) return { text: SPEND_NOT_FOR_YOU_TEXT, note: 'spend:not_for_you' };
  if (input.reader === undefined)
    return { text: SPEND_UNAVAILABLE_TEXT, note: 'spend:unavailable' };
  let record: SpendRecord;
  try {
    record = input.reader.current();
  } catch {
    return { text: SPEND_UNAVAILABLE_TEXT, note: 'spend:unavailable' };
  }
  const tz = input.trip?.timeZone;
  const figures = spendFigures(record, input.reader.budgetUsd, {
    now: input.now,
    today: localDate(input.now, tz ?? 'UTC'),
    ...(tz !== undefined ? { timeZone: tz } : {}),
    ...(input.trip !== null ? { tripStart: input.trip.startDate } : {}),
  });
  return {
    text: spendAnswerText(figures, input.searches, { offline: input.offline }),
    note: 'spend:answer',
  };
}

/**
 * T-322: this DM line is a spend ask that `spendTurn` answers with the
 * numbers (or the can't-read line): any spend form, in the DM of someone who
 * sees them. Such a line is never an open DM question's answer (the
 * preferences question, a rename yes/no): the question stays open for the
 * next line. Anyone else's "spend" keeps its old path, answer window included.
 */
export function isOperatorSpendDm(input: {
  readonly text: string;
  readonly lane: 'group' | 'dm';
  readonly sees: boolean;
}): boolean {
  return input.lane === 'dm' && input.sees && parseSpendAsk(input.text) !== undefined;
}

export type DueSpendAlert =
  | {
      readonly kind: 'send';
      readonly to: readonly Member[];
      readonly level: SpendAlertLevel;
      readonly text: string;
    }
  | { readonly kind: 'no_lane'; readonly level: SpendAlertLevel }
  /** `spend-alerts.json` can't be read: nothing is sent (never a repeat), the caller warns once. */
  | { readonly kind: 'unreadable'; readonly level: SpendAlertLevel };

/**
 * After a turn: the budget DM that is due now, claimed machine-wide, or
 * undefined. A damaged claims file sends nothing (`unreadable`). `hasLane(m)` is false when `m` can't be DMed (opted out, still
 * in setup): with nobody left to tell, nothing is claimed and the caller
 * logs a warning.
 */
export function dueSpendAlert(input: {
  readonly reader: SpendReader;
  readonly recipients: readonly Member[];
  readonly hasLane: (m: Member) => boolean;
}): DueSpendAlert | undefined {
  try {
    const record = input.reader.current();
    // r3 #3: read (and prune) the claims on every turn, under 80% too, so a reset
    // spend file re-arms before it crosses the line again.
    const claims = input.reader.alertClaims();
    const level = spendAlertLevel(record.estimatedUsd, input.reader.budgetUsd);
    if (level === undefined) return undefined;
    if (claims === 'unreadable') return { kind: 'unreadable', level };
    if (claims.includes(level)) return undefined;
    const to = input.recipients.filter((m) => input.hasLane(m));
    if (to.length === 0) return { kind: 'no_lane', level };
    if (!input.reader.claimAlert(level)) return undefined;
    return {
      kind: 'send',
      to,
      level,
      text: spendAlertText(level, record.estimatedUsd, input.reader.budgetUsd),
    };
  } catch {
    return undefined; // the spend guard's own fault path logs a damaged or locked file
  }
}
