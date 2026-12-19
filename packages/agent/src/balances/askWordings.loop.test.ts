/**
 * T-385: balance-ask wordings. "whats the tab" (no apostrophe) is a balance
 * ask; with a booking card open, "how much do i owe?", "what's my share" and
 * "what's the damage?" answer from the ledger exactly as with no card open
 * (r2: the real balance is never hidden behind the ticket share), then one
 * line on what the card would add. Never the miss line, never the card moved.
 */
import { describe, expect, it, vi } from 'vitest';
import type { OutboundMessage } from '@trav/core';
import { isReaction } from '@trav/core';
import type { TurnResult } from '../loop.js';
import { harness, RAZZMATAZZ_ASK, type Harness } from '../runtime.testkit.js';
import { parseBalanceAsk } from './ask.js';

vi.setConfig({ testTimeout: 30_000 });

const lines = (r: TurnResult): OutboundMessage[] =>
  r.outbound.filter((o): o is OutboundMessage => !isReaction(o));
const text = (r: TurnResult): string =>
  lines(r)
    .map((m) => m.text)
    .join('\n');
async function at(h: Harness, who: string, t: string): Promise<TurnResult> {
  h.clock.advanceMs(10_000);
  return h.say(who, t);
}
const MISS = /not sure what you mean/;

describe('T-385', () => {
  it('parses "whats the tab" and friends without the apostrophe', () => {
    for (const t of [
      'whats the tab',
      '@trav whats the tab?',
      'whats the damage',
      'whats my balance',
    ])
      expect(parseBalanceAsk(t), t).toBeDefined();
    expect(parseBalanceAsk('whats the plan')).toBeUndefined();
  });

  it.each(['none', 'card'] as const)(
    'state %s: "@trav whats the tab" answers the tab',
    async (state) => {
      const h = harness();
      await at(h, 'h_dean', '@trav 2 cocktails €24, me and chase');
      if (state === 'card') await at(h, 'h_dean', RAZZMATAZZ_ASK);
      const r = await at(h, 'h_chase', '@trav whats the tab');
      expect(r.note).toBe('balances:tab');
      expect(text(r)).not.toMatch(MISS);
    },
  );

  // The review's repro: Chase owes Dean €12 for cocktails; Dean's Razzmatazz card is open.
  it.each([
    '@trav how much do i owe?',
    '@trav what do i owe',
    '@trav whats my balance',
    "@trav what's my share",
    '@trav whats my share',
  ])(
    'with a card open, "%s" gives the real balance first, then the share on the card',
    async (t) => {
      const h = harness();
      await at(h, 'h_dean', '@trav 2 cocktails €24, me and chase');
      const plain = text(await at(h, 'h_chase', '@trav how much do i owe?'));
      expect(plain).toBe('you owe Dean €12\n€24 on the tab so far');
      await at(h, 'h_dean', RAZZMATAZZ_ASK);
      const r = await at(h, 'h_chase', t);
      expect(text(r)).not.toMatch(MISS);
      expect(text(r)).toBe(`${plain}\nplus €18 for razzmatazz if it's booked`);
      expect(lines(r)).toHaveLength(1);
      expect(r.note).toBe('balances:mine_beside_card');
      expect(r.modelSources).toEqual([]);
      expect(h.auditTypes()).not.toContain('approval.granted');
      expect(h.pending().map((p) => p.status)).toEqual(['pending']);
    },
  );

  it.each(["@trav what's the damage?", '@trav whats the total', '@trav how much in total'])(
    'with a card open, "%s" from the payer gives the tab total, then the card total',
    async (t) => {
      const h = harness();
      await at(h, 'h_dean', '@trav 2 cocktails €24, me and chase');
      await at(h, 'h_dean', RAZZMATAZZ_ASK);
      const r = await at(h, 'h_dean', t);
      expect(text(r)).toBe("€24 on the tab so far\nplus €90 for razzmatazz if it's booked");
      expect(r.note).toBe('balances:total_beside_card');
      expect(h.pending().map((p) => p.status)).toEqual(['pending']);
    },
  );

  it('Henry, not on the card, gets his own position, then the card total', async () => {
    const h = harness();
    await at(h, 'h_dean', RAZZMATAZZ_ASK);
    expect(text(await at(h, 'h_henry', '@trav how much do i owe?'))).toBe(
      "you're square, nothing to pay\n€0 on the tab so far\nrazzmatazz isn't on the tab yet, €90 total if it's booked",
    );
  });

  it('a quote-reply to the card is still about the booking: no ledger answer', async () => {
    const h = harness();
    await at(h, 'h_dean', '@trav 2 cocktails €24, me and chase');
    const card = await at(h, 'h_dean', RAZZMATAZZ_ASK);
    h.clock.advanceMs(10_000);
    const r = await h.say('h_chase', "@trav what's my share", {
      replyToMessageId: lines(card)[0]!.id,
    });
    expect(r.note ?? '').not.toMatch(/^balances:/);
  });

  // safety review F1: the card lists Crowley as an adult; then his birth date makes him 14
  it.each(['@trav how much do i owe?', "@trav what's the damage?", "@trav what's my share"])(
    'Crowley turns out to be a minor while the card is open: "%s" gets no share line',
    async (t) => {
      const h = harness();
      await at(h, 'h_dean', '@trav 2 cocktails €24, me and chase');
      await at(h, 'h_dean', RAZZMATAZZ_ASK);
      expect(h.pending()[0]!.payers.some((p) => p.memberId === 'mem_crowley')).toBe(true);
      const m = h.runtime.stores.group.members.get('mem_crowley' as never)!;
      h.runtime.stores.group.members.upsert({ ...m, birthDate: '2012-01-01', ageBand: 'under18' });
      const r = await at(h, 'h_crowley', t);
      expect(text(r)).not.toMatch(/share|if it's booked|razzmatazz|you owe/);
      expect(text(r)).not.toMatch(MISS);
      if (t !== "@trav what's the damage?") expect(text(r)).toMatch(/^you don't owe anyone/);
      expect(h.auditTypes()).not.toContain('approval.granted');
    },
  );

  it('a minor asking beside the card gets the minor line, never a debt', async () => {
    const h = harness();
    await at(h, 'h_dean', '@trav 2 cocktails €24, me and chase');
    await at(h, 'h_dean', RAZZMATAZZ_ASK);
    const m = h.runtime.stores.group.members.get('mem_henry' as never)!;
    h.runtime.stores.group.members.upsert({ ...m, birthDate: '2012-02-01', ageBand: 'under18' });
    const r = await at(h, 'h_henry', "@trav what's my share");
    expect(text(r)).not.toMatch(/you owe/);
  });

  it('with nothing open, "how much do i owe?" is answered as before (no card line)', async () => {
    const h = harness();
    await at(h, 'h_dean', '@trav 2 cocktails €24, me and chase');
    const r = await at(h, 'h_chase', '@trav how much do i owe?');
    expect(r.note).toBe('balances:mine');
    expect(text(r)).not.toMatch(/isn't on the tab yet/);
  });
});
