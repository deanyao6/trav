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
import { proposalExpiresAt } from '../booking/proposals.js';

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
      // T-396: beside an open card the same tab comes as text with the card's line last
      expect(r.note).toBe(state === 'card' ? 'balances:total_beside_card' : 'balances:tab');
      expect(text(r)).toMatch(/^running tab, €24 so far\n/);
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

  // T-396: one form for every total wording: the full running tab (as with no card,
  // who owes whom included), then the card's total as the last line, in one message
  it.each([
    "@trav what's the damage?",
    '@trav whats the total',
    '@trav how much in total',
    '@trav whats the tab',
    '@trav how much have we spent so far',
    "@trav who's paid for what",
  ])(
    'with a card open, "%s" from the payer gives the running tab, then the card total',
    async (t) => {
      const none = harness();
      await at(none, 'h_dean', '@trav 2 cocktails €24, me and chase');
      const plain = lines(await at(none, 'h_dean', '@trav whats the tab'));
      expect(plain[0]!.card?.type).toBe('settle_up');
      const h = harness();
      await at(h, 'h_dean', '@trav 2 cocktails €24, me and chase');
      await at(h, 'h_dean', RAZZMATAZZ_ASK);
      const r = await at(h, 'h_dean', t);
      expect(lines(r)).toHaveLength(1);
      expect(lines(r)[0]!.card).toBeUndefined();
      expect(text(r)).toBe(`${plain[0]!.text}\nplus €90 for razzmatazz if it's booked`);
      expect(text(r)).toMatch(/Chase owes €12/);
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

describe('T-395: the card line follows the card, not the 2-minute reply window', () => {
  async function opened(): Promise<{ h: Harness; until: number }> {
    const h = harness();
    await at(h, 'h_dean', '@trav 2 cocktails €24, me and chase');
    await at(h, 'h_dean', RAZZMATAZZ_ASK);
    const p = h.pending()[0]!;
    const d = h.runtime.stores.group.bookings.getDecision(p.proposalId)!.decision;
    const until = proposalExpiresAt(d, p);
    expect(until).toBeDefined();
    return { h, until: Date.parse(until!) };
  }
  const SHARE = "plus €18 for razzmatazz if it's booked";

  it("the reviewer's repro: every ask keeps the card line at +30 s, +130 s, +135 s and +140 s", async () => {
    const h = harness();
    await h.say('h_dean', '@trav 2 cocktails €24, me and chase');
    h.clock.advanceMs(10_000);
    await h.say('h_dean', RAZZMATAZZ_ASK);
    const steps: [number, string, string, RegExp][] = [
      [30_000, 'h_henry', '@trav how much do i owe?', /razzmatazz isn't on the tab yet, €90 total/],
      [100_000, 'h_henry', '@trav whats my balance', /razzmatazz isn't on the tab yet, €90 total/],
      [
        5_000,
        'h_chase',
        '@trav how much do i owe?',
        /^you owe Dean €12\n[\s\S]*\nplus €18 for razzmatazz/,
      ],
      [
        5_000,
        'h_chase',
        "@trav what's my share",
        /^you owe Dean €12\n[\s\S]*\nplus €18 for razzmatazz/,
      ],
    ];
    for (const [ms, who, t, want] of steps) {
      h.clock.advanceMs(ms);
      const r = await h.say(who, t);
      expect(r.note, t).toBe('balances:mine_beside_card');
      expect(text(r), t).toMatch(want);
    }
    expect(h.pending().map((p) => p.status)).toEqual(['pending']);
  });

  it('at +3 min and just before the card expires: the card line', async () => {
    const { h, until } = await opened();
    h.clock.advanceMs(3 * 60_000);
    expect(
      text(await h.say('h_chase', '@trav how much do i owe?'))
        .split('\n')
        .at(-1),
    ).toBe(SHARE);
    h.clock.set(new Date(until - 1_000).toISOString());
    const r = await h.say('h_chase', "@trav what's the damage");
    expect(r.note).toBe('balances:total_beside_card');
    expect(text(r).split('\n').at(-1)).toBe("plus €90 for razzmatazz if it's booked");
  });

  it('past its expiry (before and after the expiry job runs): no card line, the plain ledger answer', async () => {
    const { h, until } = await opened();
    h.clock.set(new Date(until + 1_000).toISOString());
    const late = await h.say('h_chase', '@trav how much do i owe?');
    expect(late.note).toBe('balances:mine');
    expect(text(late)).toBe('you owe Dean €12\n€24 on the tab so far');
    await h.runtime.drain();
    expect(h.pending()).toEqual([]);
    const after = await h.say('h_chase', "@trav what's my balance");
    expect(after.note).toBe('balances:mine');
    expect(text(after)).not.toMatch(/razzmatazz/);
    const tab = await h.say('h_chase', '@trav whats the tab');
    expect(tab.note).toBe('balances:tab');
  });
});

describe('T-397: balance asks in a DM beside an open card are code, never the model', () => {
  function minor(h: Harness, id: string): void {
    const m = h.runtime.stores.group.members.get(id as never)!;
    h.runtime.stores.group.members.upsert({ ...m, birthDate: '2012-01-01', ageBand: 'under18' });
  }

  it.each(['how much do i owe?', "what's my share", 'whats my balance'])(
    'a minor\'s DM "%s": the minor balance line, no card line',
    async (t) => {
      const h = harness();
      await at(h, 'h_dean', '@trav 2 cocktails €24, me and chase');
      await at(h, 'h_dean', RAZZMATAZZ_ASK);
      minor(h, 'mem_henry');
      h.clock.advanceMs(10_000);
      const r = await h.dm('h_henry', t);
      expect(r.note).toBe('balances:mine');
      expect(r.modelSources).toEqual([]);
      expect(text(r)).toBe("you don't owe anyone, under-18s never do");
      expect(lines(r).every((m) => m.to.kind === 'member')).toBe(true);
    },
  );

  it("an adult's DM: the position, then the share on the card; to the asker only", async () => {
    const h = harness();
    await at(h, 'h_dean', '@trav 2 cocktails €24, me and chase');
    await at(h, 'h_dean', RAZZMATAZZ_ASK);
    h.clock.advanceMs(10_000);
    const r = await h.dm('h_chase', 'how much do i owe?');
    expect(r.note).toBe('balances:mine_beside_card');
    expect(r.modelSources).toEqual([]);
    expect(text(r)).toBe(
      "you owe Dean €12\n€24 on the tab so far\nplus €18 for razzmatazz if it's booked",
    );
    expect(lines(r).map((m) => m.to)).toEqual([{ kind: 'member', memberId: 'mem_chase' }]);
    expect(h.pending().map((p) => p.status)).toEqual(['pending']);
  });
});

describe('lane-corrections-2 review: the DM total wording and the guardian question beside a card', () => {
  it.each(['whats the tab', "what's the total", 'how much have we spent'])(
    'a DM "%s": the asker\'s own share on the card, not its group total',
    async (t) => {
      const h = harness();
      await at(h, 'h_dean', '@trav 2 cocktails €24, me and chase');
      await at(h, 'h_dean', RAZZMATAZZ_ASK);
      h.clock.advanceMs(10_000);
      const r = await h.dm('h_chase', t);
      expect(r.modelSources).toEqual([]);
      expect(text(r).split('\n').at(-1)).toBe("plus €18 for razzmatazz if it's booked");
      expect(text(r)).toMatch(/^you owe Dean €12\n/);
      expect(lines(r).map((m) => m.to)).toEqual([{ kind: 'member', memberId: 'mem_chase' }]);
    },
  );

  it('a DM total wording from someone not on the card keeps the not-on-the-tab form', async () => {
    const h = harness();
    await at(h, 'h_dean', '@trav 2 cocktails €24, me and chase');
    await at(h, 'h_dean', RAZZMATAZZ_ASK);
    h.clock.advanceMs(10_000);
    const r = await h.dm('h_henry', 'whats the tab');
    expect(text(r).split('\n').at(-1)).toBe(
      "razzmatazz isn't on the tab yet, €90 total if it's booked",
    );
  });

  /** Dean's €60 dinner for everyone, the card open, then Crowley (on the card, no guardian) turns out to be 14. */
  async function guardianAsked(): Promise<Harness> {
    const h = harness();
    await at(h, 'h_dean', '@trav dinner €60, everyone');
    await at(h, 'h_dean', RAZZMATAZZ_ASK);
    const m = h.runtime.stores.group.members.get('mem_crowley' as never)!;
    h.runtime.stores.group.members.upsert({ ...m, birthDate: '2012-01-01', ageBand: 'under18' });
    return h;
  }

  it.each([
    ['h_dean', '@trav whats the tab'],
    ['h_dean', '@trav what do i owe'],
    ['h_chase', "@trav what's my share"],
    ['h_chase', "@trav what's the damage"],
  ])('%s "%s": the guardian question goes out alone, no card line', async (who, t) => {
    const h = await guardianAsked();
    const r = await at(h, who, t);
    const group = lines(r).filter((m) => m.to.kind === 'group');
    expect(group).toHaveLength(1);
    expect(group[0]!.text).not.toMatch(/razzmatazz|if it's booked/);
    expect(group[0]!.text).toMatch(/Crowley/);
    expect(h.pending().map((p) => p.status)).toEqual(['pending']);
  });

  it('in a DM too: the "can\'t split yet" line alone, no card line', async () => {
    const h = await guardianAsked();
    const r = await h.dm('h_chase', "what's my share");
    expect(text(r)).toMatch(/^can't split yet/);
    expect(text(r)).not.toMatch(/razzmatazz|if it's booked/);
  });
});
