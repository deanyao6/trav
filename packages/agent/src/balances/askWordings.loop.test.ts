/**
 * T-385: balance-ask wordings. "whats the tab" (no apostrophe) is a balance
 * ask; with a booking card open, "how much do i owe?" and "what's the damage?"
 * answer from the tab and say the card isn't on it yet, never the miss line.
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

  it.each(['@trav how much do i owe?', "@trav what's the damage?", '@trav whats my balance'])(
    'with a card open, "%s" gives the share on the card and says it is not on the tab yet',
    async (t) => {
      const h = harness();
      await at(h, 'h_dean', '@trav 2 cocktails €24, me and chase');
      await at(h, 'h_dean', RAZZMATAZZ_ASK);
      const r = await at(h, 'h_chase', t);
      expect(text(r)).not.toMatch(MISS);
      expect(text(r)).toBe("your razzmatazz share is €18 if it's booked. it isn't on the tab yet");
      expect(r.note).toBe('booking:share_ask');
      expect(r.modelSources).toEqual([]);
      expect(h.auditTypes()).not.toContain('approval.granted');
      expect(h.pending().map((p) => p.status)).toEqual(['pending']);
    },
  );

  it('Henry, not on the card, gets the total instead', async () => {
    const h = harness();
    await at(h, 'h_dean', RAZZMATAZZ_ASK);
    expect(text(await at(h, 'h_henry', '@trav how much do i owe?'))).toBe(
      "razzmatazz is €90 total if it's booked. it isn't on the tab yet",
    );
  });

  it('with nothing open, "how much do i owe?" is answered as before (no card line)', async () => {
    const h = harness();
    await at(h, 'h_dean', '@trav 2 cocktails €24, me and chase');
    const r = await at(h, 'h_chase', '@trav how much do i owe?');
    expect(r.note).toBe('balances:mine');
    expect(text(r)).not.toMatch(/isn't on the tab yet/);
  });
});
