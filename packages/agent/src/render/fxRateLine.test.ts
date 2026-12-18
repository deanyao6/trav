import { describe, expect, it } from 'vitest';
import type { Expense } from '@trav/core';
import { ledger, money } from '@trav/core';
import { ECB_REFERENCE_SOURCE, REFERENCE_SOURCE } from '@trav/adapters';
import { renderExpenseLogged } from './expenseConfirm.js';
import { rateEquation, referenceRateLine, tripAmountWords } from './fxRateLine.js';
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
const RATE = "$1 = €0.92 at the ECB reference rate for fri mar 13. your bank's may differ";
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

  it('T-301: the rate reads in the direction of the expense, both sides as money', () => {
    const czk = museum(ECB_REFERENCE_SOURCE, {
      original: {
        amount: money(90000, 'CZK'),
        rate: '25.12',
        rateDate: '2026-03-13',
        source: ECB_REFERENCE_SOURCE,
      },
    });
    // one koruna at 25.12 per euro is €0.04 and ten are €0.40, under 50 cents, so a hundred
    expect(referenceRateLine(czk)).toMatch(/^CZK 100 = €3\.98 at the ECB reference rate/);
    const isk = museum(REFERENCE_SOURCE, {
      original: {
        amount: money(500000, 'ISK'),
        rate: '150.2',
        rateDate: '2026-03-13',
        source: REFERENCE_SOURCE,
      },
    });
    expect(referenceRateLine(isk)).toMatch(/^ISK 100 = €0\.67 at the reference rate/);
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
    expect(line).toMatch(/^€1 = CZK 25\.13 at /);
    expect(line).toContain('tell me the amount in CZK and');
    expect(line).not.toMatch(/the CZK amount|the JPY amount|in euros|in dollars/);
    expect(tripAmountWords('JPY')).toBe('the yen amount');
    expect(tripAmountWords('THB')).toBe('the amount in THB');
  });

  it('T-301: rateEquation, integer maths, half up, scaled to keep two digits', () => {
    // QA Q13: €30 souvenirs on a dollar trip, stored as 0.9223 euros per dollar
    expect(rateEquation('0.9223', 'EUR', 'USD')).toBe('€1 = $1.08');
    expect(rateEquation('1.0842', 'USD', 'EUR')).toBe('$1 = €0.92');
    expect(rateEquation('1', 'USD', 'EUR')).toBe('$1 = €1');
    expect(rateEquation('0.8', 'GBP', 'USD')).toBe('£1 = $1.25');
    // half up at the cent: 1 / 0.8 exactly 1.25; 1 / 1.6 = 0.625 → 0.63
    expect(rateEquation('1.6', 'USD', 'EUR')).toBe('$1 = €0.63');
    // a yen trip: 0 decimals, $1 = ¥150
    expect(rateEquation('0.006667', 'USD', 'JPY')).toBe('$1 = ¥150');
    // yen paid on a dollar trip: ¥1 is under a cent, so ¥100
    expect(rateEquation('150', 'JPY', 'USD')).toBe('¥100 = $0.67');
    // won on a yen trip: ₩100 = ¥11 is under 50 yen, so ₩1,000
    expect(rateEquation('9.2', 'KRW', 'JPY')).toBe('₩1,000 = ¥109');
    // review: never 3 to 5% off the booked rate
    expect(rateEquation('88.0', 'INR', 'USD')).toBe('₹100 = $1.14');
    expect(rateEquation('8.7', 'HKD', 'EUR')).toBe('HKD 10 = €1.15');
    // nothing made up from a zero or malformed rate
    expect(rateEquation('0', 'USD', 'EUR')).toBeUndefined();
    expect(rateEquation('0.000', 'USD', 'EUR')).toBeUndefined();
    expect(rateEquation('-1', 'USD', 'EUR')).toBeUndefined();
    expect(rateEquation('1e3', 'USD', 'EUR')).toBeUndefined();
    expect(rateEquation('', 'USD', 'EUR')).toBeUndefined();
    // every printed equation is within 1% of 1 / rate
    const probes: [string, string, string][] = [
      ['88.0', 'INR', 'USD'],
      ['8.7', 'HKD', 'EUR'],
      ['25.12', 'CZK', 'EUR'],
      ['150', 'JPY', 'USD'],
      ['1380', 'KRW', 'USD'],
      ['1.0842', 'USD', 'EUR'],
      ['0.9223', 'EUR', 'USD'],
      ['0.006667', 'USD', 'JPY'],
    ];
    const amount = (side: string): number => Number(side.replace(/[^0-9.]/gu, ''));
    for (const [rate, paid, trip] of probes) {
      const [left, right] = rateEquation(rate, paid, trip)!.split(' = ');
      const truth = amount(left!) / Number(rate);
      expect(Math.abs(amount(right!) - truth) / truth, `${paid}→${trip}`).toBeLessThanOrEqual(0.01);
    }
    // the line is shorter than the old "converted at … (€1 = 1.0842 in dollars)" one
    expect(RATE.length).toBeLessThan(
      "converted at the ECB reference rate for fri mar 13 (€1 = 1.0842 in dollars). your bank's may differ"
        .length,
    );
  });
});
