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

/** Whether a running tab of this trip already carried the "no rush" line. */
export function runningTabFooterSaid(stores: Stores, groupId: string, tripId: string): boolean {
  return stores.group.runtime.get(RUNNING_TAB_NS, groupId, tripId) !== undefined;
}

/**
 * Marks the trip once `message` (a running tab, or anything else) carries the
 * "no rush" line; a message without it (an all-square tab, a family tab)
 * leaves the trip unmarked.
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
  stores.group.runtime.put({
    namespace: RUNNING_TAB_NS,
    groupId,
    tripId,
    key: tripId,
    value: { at: now },
  });
}
