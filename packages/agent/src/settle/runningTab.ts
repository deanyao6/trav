/**
 * T-126 (VOICE §1 rule 2, §4.6 A): the running tab's "no rush" line is said
 * once per trip. The first running tab that carries it leaves a mark in the
 * group's runtime state (tied to the trip, so `deleteTrip` clears it); later
 * running tabs of the same trip end at the balances. Presentation only: the
 * balances, the card and who owes whom never depend on the mark.
 */
import type { IsoDateTime, OutboundMessage, Stores } from '@trav/core';
import { RUNNING_TAB_FOOTER } from '../render/settleUp.js';

/** Runtime-state namespace of the "this trip's running tab already said no rush" marks. */
export const RUNNING_TAB_NS = 'running_tab';

/** Logs a failed read or write of the mark: the error's name only, never group text. */
function logMarkFailure(what: 'read' | 'write', e: unknown): void {
  const name = e instanceof Error ? e.name : typeof e;
  console.warn(`running_tab: mark ${what} failed (${name}); the tab still posts`);
}

/**
 * Whether a running tab of this trip already carried the "no rush" line. A
 * failed read counts as "not yet" (T-126 r1 #2): the tab posts with the line.
 */
export function runningTabFooterSaid(stores: Stores, groupId: string, tripId: string): boolean {
  try {
    return stores.group.runtime.get(RUNNING_TAB_NS, groupId, tripId) !== undefined;
  } catch (e) {
    logMarkFailure('read', e);
    return false;
  }
}

/**
 * Marks the trip once `message` (a running tab, or anything else) carries the
 * "no rush" line; a message without it (an all-square tab, a family tab)
 * leaves the trip unmarked. Written at compose time: both callers hand the
 * message to the send path in loop.ts, so marking after delivery is T-412.
 */
export function noteRunningTab(
  stores: Stores,
  groupId: string,
  tripId: string,
  message: Pick<OutboundMessage, 'text'>,
  now: IsoDateTime,
): void {
  if (!message.text.split('\n').includes(RUNNING_TAB_FOOTER)) return;
  if (runningTabFooterSaid(stores, groupId, tripId)) return;
  // T-126 r1 #2: the mark is presentation only; a failed write never costs the tab.
  try {
    stores.group.runtime.put({
      namespace: RUNNING_TAB_NS,
      groupId,
      tripId,
      key: tripId,
      value: { at: now },
    });
  } catch (e) {
    logMarkFailure('write', e);
  }
}
