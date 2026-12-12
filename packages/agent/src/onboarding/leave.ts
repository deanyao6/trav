/**
 * T-170 (D-055): "@trav leave". A lead asks, Trav says exactly what goes (and
 * whether the tab is still open), the same lead replies "delete it" within 10
 * minutes, then Trav says goodbye, deletes the group's data in both stores
 * (`Stores.deleteGroup`, one transaction; audit rows stay, tombstoned) and
 * leaves the conversation where the channel can. Rules only, never the model.
 */
import type { GroupId, IsoDateTime, Member, MemberId, MessageId, Stores } from '@trav/core';
import { parseIso, safety } from '@trav/core';
import { tripMoney } from '../context/tripMoney.js';

/** How long "delete it" may follow "@trav leave". */
export const LEAVE_CONFIRM_WINDOW_MS = 10 * 60_000;

/**
 * Who may delete the group: a lead (or guardian). A group with no active lead
 * lets any adult, active, non-guest member do it. Never a guest or a minor.
 */
export function mayDeleteGroup(me: Member, members: readonly Member[], now: IsoDateTime): boolean {
  if (!me.active || me.leftAt !== undefined || me.role === 'guest') return false;
  if (safety.isMinor(me, now)) return false;
  if (me.role === 'lead' || me.role === 'guardian') return true;
  return !members.some(
    (m) => m.active && m.leftAt === undefined && (m.role === 'lead' || m.role === 'guardian'),
  );
}

/** Any trip of the group still has someone owing or owed (or a minor's share waiting on a guardian). */
export function groupHasOpenBalances(
  stores: Stores,
  groupId: GroupId,
  members: readonly Member[],
  now: IsoDateTime,
): boolean {
  return stores.group.trips.listByGroup(groupId).some((trip) => {
    const money = tripMoney({
      trip,
      members,
      expenses: stores.group.expenses.listByTrip(trip.tripId),
      entries: stores.group.expenses.listEntries(trip.tripId),
      payments: stores.group.settlements.listByTrip(trip.tripId),
      now,
    });
    return (
      money.kind === 'needs_guardian' || money.ledger.balances.some((b) => b.net.amountMinor !== 0)
    );
  });
}

/** One open "@trav leave" question. */
export interface LeaveAsk {
  readonly memberId: MemberId;
  readonly at: IsoDateTime;
  /** The confirm question as it went out (a quote-reply to it is an answer to it). */
  readonly questionId?: MessageId;
  /** The asker has said something else in the group since: a bare "no" now answers something else. */
  readonly spokeSince: boolean;
}

/** The open "@trav leave" questions, one per group (in memory: a restart just means asking again). */
export interface LeaveAsks {
  ask(groupId: GroupId, memberId: MemberId, now: IsoDateTime): void;
  /** The confirm question went out as this message. */
  noteQuestion(groupId: GroupId, messageId: MessageId): void;
  /** The asker's group line that was neither a confirm nor a cancel. */
  noteSpoke(groupId: GroupId): void;
  /** The open question, while it is open. */
  openFor(groupId: GroupId, now: IsoDateTime): LeaveAsk | undefined;
  clear(groupId: GroupId): void;
}

/**
 * T-170 r2 #4: a "no" / "cancel" calls the leave off only when it is clearly
 * about it: a quote-reply to the confirm question, or the asker's very next
 * group line. Later, a bare "no" answers whatever else was asked.
 */
export function isAboutLeave(ask: LeaveAsk, replyToMessageId: MessageId | undefined): boolean {
  if (replyToMessageId !== undefined)
    return ask.questionId !== undefined && replyToMessageId === ask.questionId;
  return !ask.spokeSince;
}

export function createLeaveAsks(): LeaveAsks {
  const open = new Map<GroupId, LeaveAsk>();
  const patch = (groupId: GroupId, p: Partial<LeaveAsk>): void => {
    const a = open.get(groupId);
    if (a !== undefined) open.set(groupId, { ...a, ...p });
  };
  return {
    ask(groupId, memberId, now) {
      open.set(groupId, { memberId, at: now, spokeSince: false });
    },
    noteQuestion(groupId, messageId) {
      patch(groupId, { questionId: messageId });
    },
    noteSpoke(groupId) {
      patch(groupId, { spokeSince: true });
    },
    openFor(groupId, now) {
      const a = open.get(groupId);
      if (a === undefined) return undefined;
      if (parseIso(now) - parseIso(a.at) > LEAVE_CONFIRM_WINDOW_MS) {
        open.delete(groupId);
        return undefined;
      }
      return a;
    },
    clear(groupId) {
      open.delete(groupId);
    },
  };
}
