/**
 * T-126: the running tab's "no rush" line is said on the trip's first running
 * tab only, on request as on schedule. Presentation only: the card's
 * balances are the same either way.
 */
import { describe, expect, it } from 'vitest';
import type { OutboundMessage, SettleUpCard } from '@trav/core';
import { BARCELONA } from '../compose.js';
import { RUNNING_TAB_FOOTER } from '../render/settleUp.js';
import { harness } from '../runtime.testkit.js';
import { RUNNING_TAB_NS, noteRunningTab, runningTabFooterSaid } from './runningTab.js';

function tabOf(outbound: readonly unknown[]): OutboundMessage & { card: SettleUpCard } {
  const m = outbound.find(
    (o): o is OutboundMessage =>
      typeof o === 'object' &&
      o !== null &&
      'card' in o &&
      (o as OutboundMessage).card?.type === 'settle_up',
  );
  expect(m, 'a settle_up card').toBeDefined();
  return m as OutboundMessage & { card: SettleUpCard };
}

describe('running tab footer once per trip (T-126)', () => {
  it('on request: the first tab says "no rush", the next one ends at the balances', async () => {
    const h = harness();
    await h.say('h_dean', '@trav i paid €84 for dinner, split with everyone but Henry');
    expect(runningTabFooterSaid(h.runtime.stores, BARCELONA.groupId, BARCELONA.tripId)).toBe(false);
    const first = tabOf((await h.say('h_dean', "@trav who's paid for what so far")).outbound);
    expect(first.card.mode).toBe('running');
    expect(first.text.split('\n')).toContain(RUNNING_TAB_FOOTER);
    expect(runningTabFooterSaid(h.runtime.stores, BARCELONA.groupId, BARCELONA.tripId)).toBe(true);

    const second = tabOf((await h.say('h_chase', "@trav who's paid for what so far")).outbound);
    expect(second.text).not.toContain('no rush');
    // Same numbers on both cards: only the footer went.
    expect(second.card.balances).toEqual(first.card.balances);
    expect(second.text.split('\n').slice(0, -1)).toEqual(first.text.split('\n').slice(0, -2));
  });

  it('an all-square tab says no footer and leaves the trip unmarked', () => {
    const h = harness();
    const stores = h.runtime.stores;
    noteRunningTab(
      stores,
      BARCELONA.groupId,
      BARCELONA.tripId,
      { text: 'nobody owes anybody. rare. enjoy it' },
      h.clock.now(),
    );
    expect(runningTabFooterSaid(stores, BARCELONA.groupId, BARCELONA.tripId)).toBe(false);
    noteRunningTab(
      stores,
      BARCELONA.groupId,
      BARCELONA.tripId,
      { text: `running tab\nDean is owed €12\nChase owes €12\n${RUNNING_TAB_FOOTER}` },
      h.clock.now(),
    );
    expect(runningTabFooterSaid(stores, BARCELONA.groupId, BARCELONA.tripId)).toBe(true);
    // The mark is the trip's: it goes with the trip.
    const row = stores.group.runtime.get(RUNNING_TAB_NS, BARCELONA.groupId, BARCELONA.tripId);
    expect(row?.tripId).toBe(BARCELONA.tripId);
    expect(runningTabFooterSaid(stores, BARCELONA.groupId, 'trip_other')).toBe(false);
  });
});
