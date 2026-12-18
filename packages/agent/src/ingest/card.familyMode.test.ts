/**
 * T-290 r2 #2 (T-067's lines): a shared card charge that posts at another
 * amount changes the tab; its only notice is a DM to the owner naming the
 * merchant. In a family-mode group (Henry made 14 here) a drink-named merchant
 * must not make that ledger change silent: the line is a ledger record. A
 * minor owner is never imported (SAFETY §2.7), so the minor's-DM neutral form
 * is covered on the send path (`outbound/send.ledgerRecord.test.ts`).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Money, OutboundMessage, Outbound } from '@trav/core';
import { safety } from '@trav/core';
import type { LinkedAccount, ProviderTransaction, TransactionsSyncResult } from '@trav/adapters';
import { createMockTransactions } from '@trav/adapters';
import { BARCELONA } from '../compose.js';
import { repoRoot } from '../model/paths.js';
import { harness, type Harness } from '../runtime.testkit.js';
import { postedAskText, postedUpdatedText } from './card.js';

const G = BARCELONA.groupId;
const CROWLEY = 'mem_crowley';
const MERCHANT = 'Rum Bar Grace Bay';
const eur = (amountMinor: number): Money => ({ amountMinor, currency: 'EUR' });

const FX = JSON.parse(
  readFileSync(join(repoRoot(), 'fixtures', 'transactions', 'mem_crowley.json'), 'utf8'),
) as {
  readonly accounts: readonly LinkedAccount[];
  readonly pages: readonly { readonly result: TransactionsSyncResult }[];
};
const rows = (): ProviderTransaction[] => FX.pages.flatMap((p) => [...p.result.added]);
const asBar = (t: ProviderTransaction): ProviderTransaction => ({ ...t, merchantName: MERCHANT });
const PENDING = asBar(rows().find((t) => t.transactionId === 'txn_crowley_uber_0315_p')!);
const POSTED = asBar(rows().find((t) => t.transactionId === 'txn_crowley_uber_0315')!);

function msg(o: Outbound | undefined): OutboundMessage {
  if (o === undefined || ('kind' in o && o.kind === 'reaction'))
    throw new Error('expected a message');
  return o as OutboundMessage;
}

function familyHarness(): Harness {
  const h = harness();
  const henry = h.runtime.stores.group.members.get('mem_henry')!;
  h.runtime.stores.group.members.upsert({ ...henry, birthDate: '2012-01-20', ageBand: 'under18' });
  h.runtime.stores.private.putConsent(CROWLEY, {
    memberId: CROWLEY,
    groupId: G,
    photos: false,
    roast: false,
    cardImport: true,
    emailImport: false,
    memoryAcrossTrips: false,
    updatedAt: h.clock.now(),
  });
  h.clock.set('2026-03-15T03:00:00+01:00');
  return h;
}

async function sharedThenPosted(h: Harness, before?: (h: Harness, expenseId: string) => void) {
  const adapter = createMockTransactions({
    clock: h.clock,
    fixtures: [
      {
        ownerMemberId: CROWLEY,
        accounts: FX.accounts,
        pages: [{ added: [PENDING], modified: [], removed: [] }],
      },
    ],
  });
  const first = await h.runtime.agent.importCardTransactions({
    groupId: G,
    ownerMemberId: CROWLEY,
    adapter,
  });
  const card = msg(first.outbound[0]);
  const tap = await h.tap('h_crowley', card.id, 'confirm');
  expect(tap.note).toBe('looks_shared:shared');
  const expense = h.runtime.stores.group.expenses
    .listByTrip(BARCELONA.tripId)
    .find((e) => e.source === 'card_transaction')!;
  before?.(h, expense.expenseId);
  h.clock.set('2026-03-16T09:00:00+01:00');
  expect(adapter.pushUpdate(CROWLEY, { added: [{ ...POSTED, amount: eur(2340) }] }).ok).toBe(true);
  const second = await h.runtime.agent.importCardTransactions({
    groupId: G,
    ownerMemberId: CROWLEY,
    adapter,
    cursor: first.nextCursor!,
  });
  const sent = h.channel
    .transcript()
    .filter((e) => e.type === 'message' && e.direction === 'outbound' && e.dmHandle === 'h_crowley')
    .map((e) => (e.type === 'message' ? e.text : ''));
  return { second, expense, sent };
}

describe('T-290 r2 #2: a card charge that posts at a new amount, in a family-mode group', () => {
  it('the group is in family mode', () => {
    const h = familyHarness();
    expect(
      safety.isFamilyMode(
        h.runtime.stores.group.groups.get(G)!,
        h.runtime.stores.group.members.listByGroup(G),
        h.clock.now(),
      ),
    ).toBe(true);
  });

  it('the tab follows, and the owner gets the line naming the merchant (not silent)', async () => {
    const h = familyHarness();
    const { second, expense, sent } = await sharedThenPosted(h);
    expect(second.ledgerUpdated).toEqual([expense.expenseId]);
    const want = postedUpdatedText(MERCHANT, eur(2340), eur(1980));
    expect(want).toMatch(/rum bar/i);
    expect(sent.at(-1)).toBe(want);
    expect(
      h
        .audit()
        .filter(
          (e) =>
            e.type === 'content.suppressed' &&
            e.payload['messageDraftId'] === msg(second.outbound[0]).id,
        ),
    ).toEqual([]);
  });

  it("the tab can't follow (a split Trav won't guess): the ask line is sent too", async () => {
    const h = familyHarness();
    const { sent } = await sharedThenPosted(h, (hh, id) => {
      const e = hh.runtime.stores.group.expenses.get(id)!;
      hh.runtime.stores.group.expenses.replace(
        { ...e, split: { method: 'exclude', excluded: [] } },
        [],
      );
    });
    expect(sent.at(-1)).toBe(postedAskText(MERCHANT, eur(2340), eur(1980)));
  });

  it('the neutral forms read as lines on their own', () => {
    expect(postedUpdatedText('', eur(3000), eur(2400))).toBe(
      'your charge posted at €30, not €24. updated it on the tab',
    );
    expect(postedAskText('', eur(3000), eur(2400))).toMatch(
      /^your charge posted at €30, the tab still says €24\./,
    );
  });
});
