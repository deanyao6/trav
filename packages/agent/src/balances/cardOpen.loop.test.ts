/**
 * T-362 (QA Q40): with a booking card open, "@trav who owes what?" got the
 * offline miss line. A ledger-only balance ask is answered whatever is
 * pending, the same as with no card, and the card is never approved, declined
 * or changed by it. An ask that could be the booking's price ("what do i owe",
 * "what's my balance", "what's the total") next to an open card was the
 * model's here; T-385 r2 answers it from the ledger first, then one line on
 * what the card would add, so a real debt is never hidden behind the share.
 */
import { describe, expect, it } from 'vitest';
import type { OutboundMessage } from '@trav/core';
import { isReaction } from '@trav/core';
import type { TurnResult } from '../loop.js';
import { RAZZMATAZZ_ASK, harness, type Harness } from '../runtime.testkit.js';
import { ledgerOnlyBalanceAsk, parseBalanceAsk } from './ask.js';

function texts(r: TurnResult): string[] {
  return r.outbound.filter((o): o is OutboundMessage => !isReaction(o)).map((m) => m.text);
}

const MISS = "i'm not sure what you mean, say it again with the thing you want booked or logged";

function makeMinor(h: Harness, memberId: string): void {
  const m = h.runtime.stores.group.members.get(memberId as never)!;
  h.runtime.stores.group.members.upsert({ ...m, birthDate: '2012-02-01', ageBand: 'under18' });
}

interface Run {
  readonly h: Harness;
  readonly turn: TurnResult;
  readonly proposalId?: string;
  readonly cardMessageId?: string;
}

async function run(opts: {
  card: boolean;
  asker: string;
  ask: string;
  minor?: string;
}): Promise<Run> {
  const h = harness();
  const logged = await h.say('h_chase', '@trav i paid €84 for dinner, split with everyone');
  expect(logged.note ?? '').not.toBe('');
  let proposalId: string | undefined;
  let cardMessageId: string | undefined;
  if (opts.card) {
    const t = await h.say('h_dean', RAZZMATAZZ_ASK);
    proposalId = h.pending()[0]?.proposalId;
    cardMessageId = t.outbound[0]?.id;
    expect(proposalId).toBeDefined();
  }
  // a minor on the card: their age is set once the card is open (a card for a
  // nightclub is never proposed to a group with a known minor), in both runs
  if (opts.minor !== undefined) makeMinor(h, opts.minor);
  const turn = await h.say(opts.asker, opts.ask);
  return {
    h,
    turn,
    ...(proposalId !== undefined ? { proposalId } : {}),
    ...(cardMessageId !== undefined ? { cardMessageId } : {}),
  };
}

const LEDGER_ASKS = [
  '@trav who owes what?',
  '@trav who owes who',
  "@trav what's the tab",
  '@trav how much have we spent',
  "@trav who's paid for what so far",
  '@trav settle up',
] as const;

describe('T-362: ledger asks with a booking card open', () => {
  it.each([
    ['the asker (Dean, who opened the card)', 'h_dean', undefined],
    ['another adult on the card (Chase)', 'h_chase', undefined],
    ['an adult not on the card (Henry)', 'h_henry', undefined],
    ['a minor on the card (Crowley)', 'h_crowley', 'mem_crowley'],
  ] as const)('%s: answered as with no card; the card is untouched', async (_l, asker, minor) => {
    for (const ask of LEDGER_ASKS) {
      const base = { asker, ask, ...(minor !== undefined ? { minor } : {}) };
      const open = await run({ ...base, card: true });
      const none = await run({ ...base, card: false });
      const got = texts(open.turn);
      expect(got, ask).not.toContain(MISS);
      expect(open.turn.note, ask).toMatch(/^balances:/u);
      // T-396 (deliberate change): an adult's running-tab ask beside the card is the
      // same tab, as text, with the card's line last; settle asks and a minor's are as before
      if (none.turn.note === 'balances:tab' && minor === undefined) {
        expect(open.turn.note, ask).toBe('balances:total_beside_card');
        expect(got, ask).toEqual([
          `${texts(none.turn)[0]!}\nplus €90 for razzmatazz if it's booked`,
        ]);
        expect(open.turn.outbound[0]).not.toHaveProperty('card');
      } else {
        expect(open.turn.note, ask).toBe(none.turn.note);
        expect(got, ask).toEqual(texts(none.turn));
      }
      // the card: still open, nothing bought, no decision recorded
      const p = open.h.runtime.stores.group.bookings.getProposal(open.proposalId as never);
      expect(p?.status, ask).toBe('pending');
      expect(
        open.h.pending().map((x) => x.proposalId),
        ask,
      ).toEqual([open.proposalId]);
      expect(
        open.h.runtime.stores.group.bookings.getGrantForProposal(open.proposalId as never)?.status,
        ask,
      ).toBe('pending');
      expect(open.h.tickets.purchaseCount(), ask).toBe(0);
      expect(open.turn.toolCalls, ask).toEqual(['get_balances']);
      const types = open.turn.auditEventIds.map(
        (id) => open.h.audit().find((e) => e.id === id)?.type,
      );
      expect(types, ask).not.toContain(undefined);
      expect(
        types.filter((t) => /^(approval|booking|proposal)\./u.test(t ?? '')),
        ask,
      ).toEqual([]);
    }
  });

  it("after the ask the card still books on Dean's tap, once", async () => {
    const open = await run({ card: true, asker: 'h_chase', ask: '@trav who owes what?' });
    expect(open.turn.note).toBe('balances:settle_up');
    const tap = await open.h.tap('h_dean', open.cardMessageId!, 'approve');
    expect(tap.note).toBe('approval:handled');
    expect(open.h.tickets.purchaseCount()).toBe(1);
  });

  it('a quote-reply to the card with a ledger-only ask is the ledger too', async () => {
    const h = harness();
    await h.say('h_chase', '@trav i paid €84 for dinner, split with everyone');
    const card = await h.say('h_dean', RAZZMATAZZ_ASK);
    const turn = await h.say('h_chase', '@trav who owes what?', {
      replyToMessageId: card.outbound[0]!.id as never,
    });
    expect(turn.note).toBe('balances:settle_up');
    expect(h.pending()).toHaveLength(1);
    expect(h.tickets.purchaseCount()).toBe(0);
  });

  // T-385 r2 (deliberate change; this test asserted "stays off the ledger"): an
  // ask that may be the booking price gets the ledger answer and the card's line.
  it('an ask that may be the booking price gets the ledger first, then the card line', async () => {
    for (const ask of ['@trav what do i owe', "@trav what's my balance"]) {
      const open = await run({ card: true, asker: 'h_chase', ask });
      const none = await run({ card: false, asker: 'h_chase', ask });
      expect(none.turn.note, ask).toBe('balances:mine');
      expect(open.turn.note, ask).toBe('balances:mine_beside_card');
      expect(texts(open.turn), ask).toEqual([
        `${texts(none.turn)[0]!}\nplus €18 for razzmatazz if it's booked`,
      ]);
      expect(open.h.pending(), ask).toHaveLength(1);
    }
    for (const ask of ["@trav what's the total", "@trav what's the damage"]) {
      const open = await run({ card: true, asker: 'h_chase', ask });
      const none = await run({ card: false, asker: 'h_chase', ask });
      expect(none.turn.note, ask).toBe('balances:tab');
      expect(open.turn.note, ask).toBe('balances:total_beside_card');
      // T-396: the full running tab (who owes whom included), then the card's line
      expect(texts(open.turn), ask).toEqual([
        `${texts(none.turn)[0]!}\nplus €90 for razzmatazz if it's booked`,
      ]);
      expect(texts(open.turn)[0], ask).toMatch(/^running tab, €84 so far\n/);
      expect(open.h.pending(), ask).toHaveLength(1);
    }
  });
});

describe('ledgerOnlyBalanceAsk', () => {
  it.each([
    '@trav who owes what?',
    '@trav settle up',
    "@trav what's the tab",
    '@trav how much have we spent so far',
    "@trav who's paid for what",
    '@trav how much is left in the budget',
  ])('%s is ledger only', (t) => {
    expect(parseBalanceAsk(t)).toBeDefined();
    expect(ledgerOnlyBalanceAsk(t)).toBe(true);
  });

  it.each([
    '@trav what do i owe',
    '@trav how much do i owe',
    '@trav do i owe anything',
    "@trav what's my balance",
    '@trav who owes me',
    "@trav what's the total",
    '@trav total so far',
    "@trav what's the damage",
    '@trav how much in total',
    '@trav how much is razzmatazz',
  ])('%s may be the booking price', (t) => {
    expect(ledgerOnlyBalanceAsk(t)).toBe(false);
  });
});
