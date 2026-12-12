// T-226 r2 (D-060): family-pot wording fixes: the private "looks shared?" DM,
// the over-budget running total, the no-rate question's grammar, and the
// live-model group prompt on a family trip.
import { describe, expect, it } from 'vitest';
import type { PendingPrivateItem } from '@trav/core';
import { ledger, markPrivate, money } from '@trav/core';
import { BARCELONA } from '../compose.js';
import { buildGroupContext, renderGroupPrompt } from '../context/groupContext.js';
import { looksPlural, noRateQuestion } from '../ingest/expenseText.js';
import { harness } from '../runtime.testkit.js';
import { potSoFar, potSoFarLine, renderLooksShared } from './expenseConfirm.js';
import { GROUP_ID, NOW, TRIP_ID, barcelonaMembers, renderCtx } from './testkit.js';

const eur = (minor: number) => money(minor, 'EUR');
const DEBT = /\bowes?\b|\bowed\b|→|\beach\b|\d+ ways\b|equal among|\bshares?\b|split with/i;

function pending(over: Partial<PendingPrivateItem> = {}): PendingPrivateItem {
  return markPrivate({
    id: 'priv_uber',
    ownerMemberId: 'mem_crowley',
    groupId: GROUP_ID,
    tripId: TRIP_ID,
    createdAt: NOW,
    source: 'card',
    sourceItemId: 'priv_tx_1',
    status: 'pending',
    amount: eur(2340),
    occurredAt: '2026-03-13T02:14:00+01:00',
    merchantDisplay: 'Uber',
    category: 'transport',
    classifier: { looksShared: true, confidence: 0.92, reason: 'late ride' },
    lowConfidence: false,
    suggestedParticipants: ['mem_crowley', 'mem_dean'],
    ...over,
  } as Omit<PendingPrivateItem, never>);
}

describe('review #4: "looks shared?" on a family trip says family tab, never a split', () => {
  const morning = '2026-03-13T10:00:00+01:00';
  const ctx = () => renderCtx(barcelonaMembers(), morning);

  it('a card charge', () => {
    const m = renderLooksShared(
      { ownerMemberId: 'mem_crowley', items: [{ item: pending() }], familyPot: true },
      ctx(),
    );
    expect(m.text).toBe(
      [
        'saw €23.40 from Uber at 2:14am',
        'looks shared. 👍 to put it on the family tab, 👎 to keep it off',
      ].join('\n'),
    );
    expect(m.card.split.participants).toEqual([]);
    expect(m.actions?.map((a) => a.id)).toEqual(['confirm', 'keep_private']);
    expect(m.text).not.toMatch(DEBT);
  });

  it('an email ride receipt: no "split with", no "who rode", even with a rider count', () => {
    const m = renderLooksShared(
      {
        ownerMemberId: 'mem_crowley',
        items: [
          {
            item: pending({ source: 'email', receiptRiders: 2 }),
            detail: 'Eixample → Poblenou, 2 riders',
          },
        ],
        familyPot: true,
      },
      ctx(),
    );
    expect(m.text.split('\n')[1]).toBe('on the family tab? 👍 yes · 👎 just me');
    expect(m.text).not.toMatch(/split with|who rode|who's splitting/);
    // a card that would have asked who rode just asks about the family tab
    const asked = renderLooksShared(
      {
        ownerMemberId: 'mem_crowley',
        items: [{ item: pending({ ridersToName: 1, suggestedParticipants: [] }) }],
        familyPot: true,
      },
      ctx(),
    );
    expect(asked.text).not.toMatch(/splitting it with you|who were|who was the other/);
    expect(asked.actions?.map((a) => a.id)).toEqual(['confirm', 'keep_private']);
  });

  it('a digest asks for the family tab', () => {
    const m = renderLooksShared(
      {
        ownerMemberId: 'mem_crowley',
        items: [
          { item: pending({ id: 'p1' }) },
          { item: pending({ id: 'p2', amount: eur(1200) }) },
          { item: pending({ id: 'p3', amount: eur(900) }) },
        ],
        familyPot: true,
      },
      ctx(),
    );
    expect(m.text.split('\n')[0]).toBe(
      '3 charges that look shared, 👍 each one you want on the family tab:',
    );
    expect(m.card.digestItems?.every((d) => d.split.participants.length === 0)).toBe(true);
  });

  it('friends trips keep their wording', () => {
    const m = renderLooksShared(
      { ownerMemberId: 'mem_crowley', items: [{ item: pending() }] },
      ctx(),
    );
    expect(m.text.split('\n')[1]).toBe(
      'looks shared. 👍 to split with Dean, 👎 to keep it off the tab',
    );
  });
});

describe('review #5: over the budget the running total says how far over', () => {
  it('under, exactly at, and over the cap', () => {
    expect(potSoFar({ total: eur(31200), budget: eur(150000) })).toBe(' · €312 of €1,500 so far');
    expect(potSoFar({ total: eur(150000), budget: eur(150000) })).toBe(
      ' · €1,500 of €1,500 so far',
    );
    expect(potSoFar({ total: eur(209500), budget: eur(150000) })).toBe(
      ' · €2,095 so far, €595 over the €1,500 budget',
    );
    expect(potSoFar({ total: eur(31200) })).toBe(' · €312 so far');
    expect(potSoFarLine({ total: eur(209500), budget: eur(150000) })).toBe(
      '€2,095 so far, €595 over the €1,500 budget',
    );
    expect(potSoFarLine({ total: eur(31200), budget: eur(150000) })).toBe(
      '€312 of the €1,500 budget so far',
    );
    expect(potSoFarLine({ total: eur(31200) })).toBe('€312 on the family tab so far');
  });
});

describe('review #8: the no-rate question agrees with its noun', () => {
  it('singular, plural, unnamed', () => {
    const why = "the tab's in EUR and i can't convert $40 yet";
    expect(noRateQuestion('museum', '$40', 'EUR')).toBe(`what was the museum in euros? ${why}`);
    expect(noRateQuestion('books', '$40', 'EUR')).toBe(`what were the books in euros? ${why}`);
    expect(noRateQuestion('museum tickets', '$40', 'EUR')).toBe(
      `what were the museum tickets in euros? ${why}`,
    );
    expect(noRateQuestion('bus', '$40', 'EUR')).toBe(`what was the bus in euros? ${why}`);
    expect(noRateQuestion('expense', '$40', 'EUR')).toBe(`what was it in euros? ${why}`);
    expect(noRateQuestion('', '$40', 'EUR')).toBe(`what was it in euros? ${why}`);
    for (const p of ['drinks', 'groceries', 'taxis', 'tapas', 'fees'])
      expect(looksPlural(p), p).toBe(true);
    for (const s of ['gas', 'glass', 'class', 'bus', 'museum', 'dinner', 'cs']) {
      expect(looksPlural(s), s).toBe(false);
    }
  });
});

describe('review #7: the live-model prompt on a family trip', () => {
  it('the pot (total, today, who paid, per-day budget and pace), no split or debt wording', async () => {
    const h = harness();
    await h.say('h_dean', '@trav I paid €84 for dinner, split with everyone but Henry');
    await h.say('h_chase', '@trav I paid €20 for the taxi, split with everyone');
    const stores = h.runtime.stores;
    const trip = stores.group.trips.get(BARCELONA.tripId)!;
    stores.group.trips.update({
      ...ledger.withSplitStyle(trip, 'family'),
      budget: { perDay: eur(30000) },
    });
    const gc = buildGroupContext(
      { group: stores.group, clock: h.clock },
      BARCELONA.groupId,
      BARCELONA.tripId,
    );
    expect(gc.pot?.total).toEqual(eur(10400));
    const { context } = renderGroupPrompt(gc, { systemPromptId: 'x', persona: 'trav' });
    const lines = context.split('\n');
    // the pot, as data
    const pot = lines.find((l) => l.startsWith('pot: '));
    expect(pot).toMatch(/^pot: €104 so far · €104 today · /);
    expect(lines.find((l) => l.startsWith('paid so far (information only): '))).toBe(
      'paid so far (information only): Dean €84 · Chase €20',
    );
    // a per-day budget reaches the model as a per-day budget, with what's left and the pace
    expect(lines.find((l) => l.startsWith('budget: '))).toMatch(
      /^budget: €300 a day \(€[\d,]+ for the trip\) · €[\d,]+ left · about €[\d,]+ a day for the \d+ days? left$/,
    );
    // the expense lines carry no split
    const expenses = lines.filter((l) => l.startsWith('- ') && l.includes('paid by'));
    expect(expenses.length).toBeGreaterThanOrEqual(2);
    for (const l of expenses) expect(l, l).not.toMatch(/equal|among|ways|everyone but|\bnot\b/);
    // nothing but the two instruction lines may say "owes", "each" or "share"
    const instructions = new Set([
      'money: family tab, one pot, nobody owes anybody and there is nothing to settle',
      'you keep the budget: talk totals, categories and who paid (information only), never shares, "each" or who owes whom',
    ]);
    expect(lines.filter((l) => instructions.has(l))).toHaveLength(2);
    // member chat quoted in "recent messages" is the members' own words, not Trav's data
    const data = lines
      .slice(
        0,
        lines.indexOf('recent messages in the group:') >= 0
          ? lines.indexOf('recent messages in the group:')
          : lines.length,
      )
      .filter((l) => !instructions.has(l));
    for (const l of data) expect(l, l).not.toMatch(DEBT);
    expect(context).not.toMatch(/balances \(positive = is owed\)/);
  });

  it('a friends trip is unchanged: the split is described', async () => {
    const h = harness();
    await h.say('h_dean', '@trav I paid €84 for dinner, split with everyone but Henry');
    const gc = buildGroupContext(
      { group: h.runtime.stores.group, clock: h.clock },
      BARCELONA.groupId,
      BARCELONA.tripId,
    );
    expect(gc.pot).toBeUndefined();
    const { context } = renderGroupPrompt(gc, { systemPromptId: 'x', persona: 'trav' });
    expect(context).toMatch(/paid by Dean · [^·]*Henry/);
    expect(context).not.toMatch(/^pot: /m);
  });
});
