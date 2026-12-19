/**
 * T-126 (VOICE §1 rule 2, §4.6 A): the running tab's "no rush" line is said
 * once per trip. The first running tab that carries it leaves a mark in the
 * group's runtime state (tied to the trip, so `deleteTrip` clears it); later
 * running tabs of the same trip end at the balances. Presentation only: the
 * balances, the card and who owes whom never depend on the mark.
 *
 * T-412: the mark is keyed by the tab that set it, so composing is
 * repeatable. A scheduled morning (`morningTabKey`) may be composed more
 * than once before it is sent (T-280 re-composes without weather); the same
 * key never counts as "already said", so every compose of that morning has
 * the line. A later tab counts the mark only once that morning was actually
 * delivered: the loop settles each claimed morning as `sent`, `silent` or
 * `lost` (`recaps/morningIdeas.ts` `settleMorning`), and a morning that did
 * not go out leaves the line for the next tab. An on-request tab
 * (`ASK_TAB_KEY`) is sent in the same turn it is composed, so its mark counts
 * from then on.
 */
import type { IsoDate, IsoDateTime, OutboundMessage, Stores } from '@trav/core';
import { RUNNING_TAB_FOOTER } from '../render/settleUp.js';

/** Runtime-state namespace of the "this trip's running tab already said no rush" marks. */
export const RUNNING_TAB_NS = 'running_tab';

/**
 * `recaps/morningIdeas.ts` `MORNING_SENT_NS`, repeated here because that
 * module imports `morningAfter.ts`, which imports this one (no import cycle).
 * A test pins the two equal.
 */
export const MORNING_OUTCOME_NS = 'morning_sent';

const MORNING_PREFIX = 'morning:';

/** The key of the running tab in the scheduled morning message for `date` (local trip date). */
export function morningTabKey(date: IsoDate): string {
  return `${MORNING_PREFIX}${date}`;
}

/**
 * The key of a running tab someone asked for. An ask is composed once and
 * sent in the same turn, so every ask shares this key and its mark always
 * counts for the next tab (only a morning's own key is exempt, below).
 */
export const ASK_TAB_KEY = 'ask';

/** Logs a failed read or write of the mark: the error's name only, never group text. */
function logMarkFailure(what: 'read' | 'write', e: unknown): void {
  const name = e instanceof Error ? e.name : typeof e;
  console.warn(`running_tab: mark ${what} failed (${name}); the tab still posts`);
}

/** Whether the morning behind a mark went out; no outcome row (a compose outside the loop) counts as out. */
function morningDelivered(stores: Stores, groupId: string, date: string): boolean {
  const row = stores.group.runtime.get(MORNING_OUTCOME_NS, groupId, date);
  if (row === undefined) return true;
  const state = (row.value as { state?: unknown } | null)?.state;
  return state === 'sent';
}

/**
 * Whether an earlier running tab of this trip already carried the "no rush"
 * line, seen from the tab with `key`. The morning that set the mark never
 * counts it (re-composing gives the same text), and a morning that was not
 * delivered never counts. A failed read counts as "not yet" (T-126 r1 #2):
 * the tab posts with the line.
 */
export function runningTabFooterSaid(
  stores: Stores,
  groupId: string,
  tripId: string,
  key: string,
): boolean {
  try {
    const row = stores.group.runtime.get(RUNNING_TAB_NS, groupId, tripId);
    if (row === undefined) return false;
    const by = (row.value as { key?: unknown } | null)?.key;
    if (typeof by !== 'string') return true;
    // Re-composing the same morning gives the same text (T-280 composes it twice).
    if (by === key && by.startsWith(MORNING_PREFIX)) return false;
    if (by.startsWith(MORNING_PREFIX)) {
      return morningDelivered(stores, groupId, by.slice(MORNING_PREFIX.length));
    }
    return true;
  } catch (e) {
    logMarkFailure('read', e);
    return false;
  }
}

/**
 * Marks the trip with `key` once `message` (a running tab, or anything else)
 * carries the "no rush" line; a message without it (an all-square tab, a
 * family tab) leaves the mark as it was. A mark that doesn't count for this
 * tab (its own, or an undelivered morning's) is replaced.
 */
export function noteRunningTab(
  stores: Stores,
  groupId: string,
  tripId: string,
  message: Pick<OutboundMessage, 'text'>,
  now: IsoDateTime,
  key: string,
): void {
  if (!message.text.split('\n').includes(RUNNING_TAB_FOOTER)) return;
  if (runningTabFooterSaid(stores, groupId, tripId, key)) return;
  // T-126 r1 #2: the mark is presentation only; a failed write never costs the tab.
  try {
    stores.group.runtime.put({
      namespace: RUNNING_TAB_NS,
      groupId,
      tripId,
      key: tripId,
      value: { key, at: now },
    });
  } catch (e) {
    logMarkFailure('write', e);
  }
}
