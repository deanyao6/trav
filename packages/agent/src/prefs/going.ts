/**
 * T-230: who a suggestion is for right now, so the blend follows attendance.
 * A DM is the asker alone. In the group it is the roster minus anyone marked
 * out of the plan in play (tonight's, else the next one), the same rule as
 * T-167's place suggestions (`tiers/suggest.ts`): someone out at a conference
 * block or sick tonight doesn't shape the afternoon's ideas.
 */
import type { IsoDateTime, Member, Stores, Trip } from '@trav/core';
import { resolveActivity, rosterMembers } from '../roster/index.js';

export function goingNow(input: {
  readonly stores: Stores;
  readonly trip: Trip | null;
  readonly members: readonly Member[];
  readonly me: Member;
  readonly lane: 'group' | 'dm';
  readonly now: IsoDateTime;
}): Member[] {
  if (input.lane === 'dm') return [input.me];
  const roster = rosterMembers(input.members);
  if (input.trip === null) return roster;
  const activities = input.stores.group.trips.listActivities(input.trip.tripId);
  const plan = resolveActivity(activities, input.trip.timeZone, input.now);
  if (plan === undefined) return roster;
  const out = new Set(
    input.stores.group.trips
      .listAttendance(plan.activityId)
      .filter((a) => a.status === 'out')
      .map((a) => a.memberId),
  );
  const left = roster.filter((m) => !out.has(m.memberId));
  return left.length > 0 ? left : roster;
}

/**
 * The payment-apps question is pointless when nobody settles up: a family tab
 * (VOICE §8), or a trip whose split style is one family pot (T-226's
 * `splitStyle: 'family'`, read defensively so this works before and after it).
 */
export function appsAskPointless(trip: Trip | null): boolean {
  if (trip === null) return false;
  if (trip.familyTab) return true;
  return (trip as Trip & { readonly splitStyle?: unknown }).splitStyle === 'family';
}
