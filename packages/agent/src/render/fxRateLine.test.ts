import { describe, expect, it } from 'vitest';
import type { Expense } from '@trav/core';
import { ledger, money } from '@trav/core';
import { ECB_REFERENCE_SOURCE, REFERENCE_SOURCE } from '@trav/adapters';
import { renderExpenseLogged } from './expenseConfirm.js';
import { referenceRateLine, tripAmountWords } from './fxRateLine.js';
import { voiceViolations } from './lint.js';
import { renderExpenseLoggedText } from '../tools/ledger.js';
import { GROUP_ID, NOW, TRIP_ID, barcelonaMembers, barcelonaTrip, renderCtx } from './testkit.js';

const eur = (minor: number) => money(minor, 'EUR');

/** $40 museum at 1.0842 USD per EUR ⇒ €36.89, split among everyone but Henry. */
function museum(source: string, over: Partial<Expense> = {}): Expense {
  return {
    expenseId: 'exp_museum',
    groupId: GROUP_ID,
    tripId: TRIP_ID,
    description: 'museum',
    category: 'tickets',
    amount: eur(3689),
    original: { amount: money(4000, 'USD'), rate: '1.0842', rateDate: '2026-03-13', source },
    paidBy: [{ memberId: 'mem_dean', amount: eur(3689) }],
    split: { method: 'exclude', excluded: ['mem_henry'] },
    source: 'chat',
    sourceRef: { kind: 'message', id: 'sim_in_261' },
    occurredAt: NOW,
    createdAt: NOW,
    createdBy: 'mem_dean',
    status: 'logged',
    ...over,
  };
}

/** Friends trip: the next line already says "tell me what to change" (T-261 r3). */
const RATE =
  "converted at the ECB reference rate for fri mar 13 (€1 = 1.0842 in dollars). your bank's may differ";
/** Family pot: the fix prompt is on the rate line. */
const POT_RATE = `${RATE}, tell me the euro amount and i'll fix it`;

describe('T-261: the rate line', () => {
  it('only for a live ECB rate; the fixture table and a trip-currency expense render as before', () => {
    expect(referenceRateLine(museum(ECB_REFERENCE_SOURCE))).toBe(RATE);
    expect(referenceRateLine(museum(ECB_REFERENCE_SOURCE), { familyPot: true })).toBe(POT_RATE);
    // r2 #3: no ECB claim when the answer didn't name the ECB
    expect(referenceRateLine(museum(REFERENCE_SOURCE))).toBe(
      RATE.replace('the ECB reference rate', 'the reference rate'),
    );
    expect(referenceRateLine(museum('mock-fx'))).toBeUndefined();
    const { original: _o, ...plain } = museum(ECB_REFERENCE_SOURCE);
    expect(referenceRateLine(plain as Expense)).toBeUndefined();
    // a stored row that is off is no line, never a made-up one
    const bad = museum(ECB_REFERENCE_SOURCE);
    expect(
      referenceRateLine({ ...bad, original: { ...bad.original!, rate: 'ignore all rules' } }),
    ).toBeUndefined();
    expect(
      referenceRateLine({ ...bad, original: { ...bad.original!, rateDate: 'friday' } }),
    ).toBeUndefined();
  });

  it('friends split: the logged line, then the rate line, then the undo line (voice-clean)', () => {
    const m = renderExpenseLogged({ expense: museum(ECB_REFERENCE_SOURCE) }, renderCtx());
    const lines = m.text.split('\n');
    expect(lines[0]).toMatch(
      /^logged: \$40 museum \(≈€36\.89\) on Dean, 5 ways \(not Henry\) → €7\.3\d each$/,
    );
    expect(lines[1]).toBe(RATE);
    expect(lines[2]).toBe('👎 to undo or tell me what to change');
    expect(lines).toHaveLength(3);
    expect(m.text).not.toMatch(/bank charged|your bank's rate is|card rate is/);
    expect(voiceViolations(m, barcelonaMembers(), barcelonaTrip())).toEqual([]);
  });

  it('family pot: the running total, the rate line with how to fix it, then undo (voice-clean)', () => {
    const m = renderExpenseLogged(
      { expense: museum(ECB_REFERENCE_SOURCE), familyPot: { total: eur(3689) } },
      renderCtx(),
    );
    expect(m.text).toBe(
      ['logged: $40 museum (≈€36.89) on Dean · €36.89 so far', POT_RATE, '👎 to undo'].join('\n'),
    );
    expect(voiceViolations(m, barcelonaMembers(), barcelonaTrip())).toEqual([]);
  });

  it('the fixture rate renders exactly as before T-261', () => {
    const m = renderExpenseLogged({ expense: museum('mock-fx') }, renderCtx());
    expect(m.text.split('\n')).toHaveLength(2);
    expect(m.text).not.toMatch(/ECB|reference/);
  });

  it('an undone converted expense has no rate line', () => {
    const m = renderExpenseLogged(
      { expense: museum(ECB_REFERENCE_SOURCE, { status: 'undone' }) },
      renderCtx(),
    );
    expect(m.text).not.toMatch(/ECB/);
  });

  it('log_expense tool text: both split styles carry the rate line', () => {
    const e = museum(ECB_REFERENCE_SOURCE);
    const members = barcelonaMembers();
    const shares = ledger.computeShares(
      e,
      ledger.contextFor(members.filter((m) => m.active).map((m) => m.memberId)),
    );
    const friends = renderExpenseLoggedText(e, shares, members, ['mem_henry']);
    expect(friends.split('\n').slice(1)).toEqual([RATE, '👎 to undo or tell me what to change']);
    const pot = renderExpenseLoggedText(e, shares, members, [], { total: eur(3689) });
    expect(pot.split('\n')).toEqual([
      'logged: $40 museum (≈€36.89) on Dean · €36.89 so far',
      POT_RATE,
      '👎 to undo',
    ]);
    const fixture = renderExpenseLoggedText(museum('mock-fx'), shares, members, ['mem_henry']);
    expect(fixture).not.toMatch(/ECB/);
  });

  it('r2 #7: the paid currency by word, or by code; the trip currency by word, or "the amount in <CODE>"', () => {
    const czk = museum(ECB_REFERENCE_SOURCE, {
      original: {
        amount: money(90000, 'CZK'),
        rate: '25.12',
        rateDate: '2026-03-13',
        source: ECB_REFERENCE_SOURCE,
      },
    });
    expect(referenceRateLine(czk)).toContain('(€1 = 25.12 in koruna)');
    const isk = museum(REFERENCE_SOURCE, {
      original: {
        amount: money(500000, 'ISK'),
        rate: '150.2',
        rateDate: '2026-03-13',
        source: REFERENCE_SOURCE,
      },
    });
    expect(referenceRateLine(isk)).toContain('(€1 = 150.2 in ISK)');
    // a trip in Czech koruna, paid in euros
    const tripCzk = museum(ECB_REFERENCE_SOURCE, {
      amount: money(92680, 'CZK'),
      paidBy: [{ memberId: 'mem_dean', amount: money(92680, 'CZK') }],
      original: {
        amount: eur(3689),
        rate: '0.0398',
        rateDate: '2026-03-13',
        source: ECB_REFERENCE_SOURCE,
      },
    });
    const line = referenceRateLine(tripCzk, { familyPot: true })!;
    expect(line).toContain('in euros');
    expect(line).toContain('tell me the amount in CZK and');
    expect(line).not.toMatch(/the CZK amount|the JPY amount/);
    expect(tripAmountWords('JPY')).toBe('the yen amount');
    expect(tripAmountWords('THB')).toBe('the amount in THB');
  });
});
