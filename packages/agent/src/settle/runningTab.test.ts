/**
 * T-126: the running tab's "no rush" line is said on the trip's first running
 * tab only, on request as on schedule. Presentation only: the card's
 * balances are the same either way. T-412: composing is repeatable (the mark
 * is keyed by the tab that set it) and a morning counts only once delivered.
 */
import { describe, expect, it, vi } from 'vitest';
import type { OutboundMessage, SettleUpCard } from '@trav/core';
import { BARCELONA } from '../compose.js';
import { RUNNING_TAB_FOOTER } from '../render/settleUp.js';
import { harness } from '../runtime.testkit.js';
import { composeMorningAfter } from '../recaps/morningAfter.js';
import { MORNING_SENT_NS } from '../recaps/morningIdeas.js';
import {
  ASK_TAB_KEY,
  MORNING_OUTCOME_NS,
  RUNNING_TAB_NS,
  morningTabKey,
  noteRunningTab,
  runningTabFooterSaid,
} from './runningTab.js';

/** Seen from a later on-request tab. */
const LATER = ASK_TAB_KEY;
const DINNER = '@trav i paid €84 for dinner, split with everyone but Henry';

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
    expect(runningTabFooterSaid(h.runtime.stores, BARCELONA.groupId, BARCELONA.tripId, LATER)).toBe(
      false,
    );
    const first = tabOf((await h.say('h_dean', "@trav who's paid for what so far")).outbound);
    expect(first.card.mode).toBe('running');
    expect(first.text.split('\n')).toContain(RUNNING_TAB_FOOTER);
    expect(runningTabFooterSaid(h.runtime.stores, BARCELONA.groupId, BARCELONA.tripId, LATER)).toBe(
      true,
    );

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
      ASK_TAB_KEY,
    );
    expect(runningTabFooterSaid(stores, BARCELONA.groupId, BARCELONA.tripId, LATER)).toBe(false);
    noteRunningTab(
      stores,
      BARCELONA.groupId,
      BARCELONA.tripId,
      { text: `running tab\nDean is owed €12\nChase owes €12\n${RUNNING_TAB_FOOTER}` },
      h.clock.now(),
      ASK_TAB_KEY,
    );
    expect(runningTabFooterSaid(stores, BARCELONA.groupId, BARCELONA.tripId, LATER)).toBe(true);
    // The mark is the trip's: it goes with the trip.
    const row = stores.group.runtime.get(RUNNING_TAB_NS, BARCELONA.groupId, BARCELONA.tripId);
    expect(row?.tripId).toBe(BARCELONA.tripId);
    expect(runningTabFooterSaid(stores, BARCELONA.groupId, 'trip_other', LATER)).toBe(false);
  });

  it('deleteTrip removes the flag with the trip (T-126 r1 #3)', () => {
    const h = harness();
    const stores = h.runtime.stores;
    noteRunningTab(
      stores,
      BARCELONA.groupId,
      BARCELONA.tripId,
      { text: `running tab\n${RUNNING_TAB_FOOTER}` },
      h.clock.now(),
      ASK_TAB_KEY,
    );
    expect(runningTabFooterSaid(stores, BARCELONA.groupId, BARCELONA.tripId, LATER)).toBe(true);
    stores.deleteTrip(BARCELONA.tripId);
    expect(
      stores.group.runtime.get(RUNNING_TAB_NS, BARCELONA.groupId, BARCELONA.tripId),
    ).toBeUndefined();
    expect(runningTabFooterSaid(stores, BARCELONA.groupId, BARCELONA.tripId, LATER)).toBe(false);
  });

  it('a failed mark read or write is logged and never costs the tab (T-126 r1 #2)', async () => {
    const h = harness();
    await h.say('h_dean', '@trav i paid €84 for dinner, split with everyone but Henry');
    const runtime = h.runtime.stores.group.runtime;
    const realGet = runtime.get.bind(runtime);
    const realPut = runtime.put.bind(runtime);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      runtime.put = (entry) => {
        if (entry.namespace === RUNNING_TAB_NS) throw new Error('disk full');
        realPut(entry);
      };
      const first = tabOf((await h.say('h_dean', "@trav who's paid for what so far")).outbound);
      expect(first.text.split('\n')).toContain(RUNNING_TAB_FOOTER);
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^running_tab: mark write failed/));
      // Nothing was saved, so the next tab says the line again rather than failing.
      runtime.get = (ns, g, k) => {
        if (ns === RUNNING_TAB_NS) throw new Error('locked');
        return realGet(ns, g, k);
      };
      const second = tabOf((await h.say('h_chase', "@trav who's paid for what so far")).outbound);
      expect(second.text.split('\n')).toContain(RUNNING_TAB_FOOTER);
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^running_tab: mark read failed/));
      // The log line carries the error's name only, never group text.
      for (const [line] of warn.mock.calls) expect(String(line)).not.toMatch(/€|Dean|disk full/);
    } finally {
      runtime.put = realPut;
      runtime.get = realGet;
      warn.mockRestore();
    }
  });

  it("the outcome namespace is the loop's morning claim namespace", () => {
    expect(MORNING_OUTCOME_NS).toBe(MORNING_SENT_NS);
  });

  it("the morning that set the mark never counts it; an ask's mark always counts", () => {
    const h = harness();
    const stores = h.runtime.stores;
    const text = { text: `running tab\n${RUNNING_TAB_FOOTER}` };
    const day = morningTabKey('2026-03-15');
    noteRunningTab(stores, BARCELONA.groupId, BARCELONA.tripId, text, h.clock.now(), day);
    // No outcome row (composed outside the loop): counts as delivered for others.
    expect(runningTabFooterSaid(stores, BARCELONA.groupId, BARCELONA.tripId, day)).toBe(false);
    expect(runningTabFooterSaid(stores, BARCELONA.groupId, BARCELONA.tripId, LATER)).toBe(true);
    const other = harness();
    noteRunningTab(
      other.runtime.stores,
      BARCELONA.groupId,
      BARCELONA.tripId,
      text,
      other.clock.now(),
      ASK_TAB_KEY,
    );
    expect(
      runningTabFooterSaid(other.runtime.stores, BARCELONA.groupId, BARCELONA.tripId, ASK_TAB_KEY),
    ).toBe(true);
  });
});

describe('the morning running tab is composed without side effects on its text (T-412)', () => {
  const DAY4 = '2026-03-15';
  const DAY5 = '2026-03-16';

  async function morningTab(h: ReturnType<typeof harness>, date: string): Promise<string> {
    const c = await composeMorningAfter(
      { stores: h.runtime.stores, clock: h.clock, ids: h.ids },
      BARCELONA.groupId,
      BARCELONA.tripId,
      date,
    );
    if (c.kind !== 'ok') throw new Error(c.kind);
    expect(c.message.card?.type, c.mode).toBe('settle_up');
    return c.message.text;
  }

  it('composing the same morning twice gives the line both times, and the same text', async () => {
    const h = harness();
    await h.say('h_dean', DINNER);
    h.clock.set(`${DAY4}T10:00:00+01:00`);
    const first = await morningTab(h, DAY4);
    const again = await morningTab(h, DAY4);
    expect(first.split('\n')).toContain(RUNNING_TAB_FOOTER);
    expect(again).toBe(first);
  });

  async function scheduledTabs(h: ReturnType<typeof harness>, at: string) {
    h.clock.set(at);
    return (await h.runtime.drain({ groupId: BARCELONA.groupId }))
      .flatMap((t) => t.outbound)
      .filter((o): o is OutboundMessage => 'text' in o && o.to.kind === 'group')
      .filter((m) => m.card?.type === 'settle_up');
  }

  it('a later morning after a delivered one does not repeat the line', async () => {
    const h = harness();
    await h.say('h_dean', DINNER);
    const [day4] = await scheduledTabs(h, `${DAY4}T10:00:00+01:00`);
    expect(day4?.text.split('\n')).toContain(RUNNING_TAB_FOOTER);
    const outcome = h.runtime.stores.group.runtime.get(MORNING_SENT_NS, BARCELONA.groupId, DAY4);
    expect((outcome?.value as { state?: string }).state).toBe('sent');
    h.clock.set(`${DAY4}T20:00:00+01:00`);
    await h.say('h_piotr', '@trav i paid €60 for dinner, everyone');
    const [day5] = await scheduledTabs(h, `${DAY5}T10:00:00+01:00`);
    expect(day5?.text.split('\n')[0]).toBe('running tab, day 5');
    expect(day5?.text).not.toContain('no rush');
  });

  it('a morning that never went out leaves the line for the next tab', async () => {
    const h = harness();
    await h.say('h_dean', DINNER);
    await scheduledTabs(h, `${DAY4}T10:00:00+01:00`);
    // As if day 4's morning had been lost after it was composed (crash, failed send).
    const stores = h.runtime.stores;
    const row = stores.group.runtime.get(MORNING_SENT_NS, BARCELONA.groupId, DAY4)!;
    stores.group.runtime.put({ ...row, value: { ...(row.value as object), state: 'lost' } });
    h.clock.set(`${DAY4}T20:00:00+01:00`);
    await h.say('h_piotr', '@trav i paid €60 for dinner, everyone');
    const [day5] = await scheduledTabs(h, `${DAY5}T10:00:00+01:00`);
    expect(day5?.text.split('\n')).toContain(RUNNING_TAB_FOOTER);
    // Day 5's tab now holds the mark; an ask after it (delivered morning) has no line.
    const ask = tabOf((await h.say('h_chase', "@trav who's paid for what so far")).outbound);
    expect(ask.text).not.toContain('no rush');
    expect(morningTabKey(DAY5)).toBe(
      (
        stores.group.runtime.get(RUNNING_TAB_NS, BARCELONA.groupId, BARCELONA.tripId)?.value as {
          key: string;
        }
      ).key,
    );
  });
});
